"""Upstream sync as a plain Dagger SDK program (no module).

  dagger run python ci/main.py sync   # merge + verify only, no side effects (local-safe)
  dagger run python ci/main.py all    # sync, then push branch, open/update PR, hand conflicts to Conductor

`all` needs env: GH_TOKEN (push + PR write), CONDUCTOR_ROUTINE_WEBHOOK (only when the merge conflicts).
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

import dagger
from dagger import ReturnType, dag

FORK = os.environ.get("FORK_REPO", "elviskahoro/pullfrog")
UPSTREAM_URL = os.environ.get("UPSTREAM_URL", "https://github.com/pullfrog/pullfrog.git")
BRANCH_PREFIX = os.environ.get("SYNC_BRANCH_PREFIX", "sync/upstream-")  # tests override; must stay under sync/
UBUNTU = "ubuntu:24.04"
NODE = "node:26.2.0-slim"
PNPM = "10.27.0"  # matches package.json packageManager
# Token is read from the container env at run time (a Dagger Secret), never baked into a layer.
CRED_HELPER = "!gh auth git-credential"  # reads GH_TOKEN from the container env


@dataclass
class Result:
    state: str  # noop | clean | conflicts
    branch: str = ""
    commits: str = ""
    fork_files_touched: list[str] = field(default_factory=list)
    conflicts: list[str] = field(default_factory=list)
    repo: dagger.Container | None = None  # container whose /repo holds the sync branch


def fork_files() -> list[str]:
    lines = Path(".fork/FORK_FILES").read_text().splitlines()
    return [l.strip() for l in lines if l.strip() and not l.lstrip().startswith("#")]


def git_base() -> dagger.Container:
    return (
        dag.container()
        .from_(UBUNTU)
        .with_exec(["apt-get", "update", "-qq"])
        .with_exec(["apt-get", "install", "-y", "-qq", "git", "gh", "curl", "ca-certificates"])
        .with_exec(["git", "config", "--global", "--add", "safe.directory", "/repo"])
        .with_exec(["git", "config", "--global", "user.name", "upstream-sync"])
        .with_exec(["git", "config", "--global", "user.email", "upstream-sync@users.noreply.github.com"])
    )


async def sync() -> Result:
    repo = dag.host().directory(".", exclude=["node_modules", ".context", ".rwx/downloads", "*.tar.gz"])
    ctr = git_base().with_directory("/repo", repo).with_workdir("/repo")

    # `remote add` fails if it exists; make it idempotent.
    ctr = ctr.with_exec(["git", "remote", "remove", "upstream"], expect=ReturnType.ANY)
    ctr = ctr.with_exec(["git", "remote", "add", "upstream", UPSTREAM_URL])
    ctr = ctr.with_exec(["git", "fetch", "upstream", "main"])

    ancestor = ctr.with_exec(["git", "merge-base", "--is-ancestor", "upstream/main", "HEAD"], expect=ReturnType.ANY)
    if await ancestor.exit_code() == 0:
        return Result("noop")

    sha = (await ctr.with_exec(["git", "rev-parse", "--short=7", "upstream/main"]).stdout()).strip()
    branch = f"{BRANCH_PREFIX}{sha}"
    ctr = ctr.with_exec(["git", "checkout", "-B", branch])
    commits = (await ctr.with_exec(["git", "log", "--oneline", "HEAD..upstream/main"]).stdout()).strip()
    base = (await ctr.with_exec(["git", "merge-base", "HEAD", "upstream/main"]).stdout()).strip()
    touched = (await ctr.with_exec(["git", "diff", "--name-only", base, "upstream/main"]).stdout()).split()
    prefixes = fork_files()
    flagged = [f for f in touched if any(f == p or (p.endswith("/") and f.startswith(p)) for p in prefixes)]

    merge = ctr.with_exec(
        ["git", "merge", "--no-ff", "-m", f"Merge upstream/main ({sha})", "upstream/main"], expect=ReturnType.ANY
    )
    if await merge.exit_code() == 0:
        return Result("clean", branch, commits, flagged, [], merge)

    unmerged = (await merge.with_exec(["git", "diff", "--name-only", "--diff-filter=U"]).stdout()).split()
    # Commit the markers so a Conductor agent can resolve them on the pushed branch.
    # `add -u` stages tracked paths only, never stray files.
    wip = merge.with_exec(["git", "add", "-u"]).with_exec(
        ["git", "commit", "-q", "-m", f"WIP: unresolved upstream merge conflicts ({sha})"]
    )
    return Result("conflicts", branch, commits, flagged, unmerged, wip)


async def verify(res: Result) -> None:
    """Typecheck + tests on a clean merge. Raises (non-zero exit) on failure."""
    assert res.repo is not None
    tree = res.repo.directory("/repo")
    store = dag.cache_volume("pullfrog-pnpm-store")
    ctr = (
        dag.container()
        .from_(NODE)
        .with_exec(["sh", "-c", "apt-get update -qq && apt-get install -y -qq git ca-certificates"])  # tests run `git init`
        .with_exec(["npm", "install", "-g", f"pnpm@{PNPM}"])
        .with_mounted_cache("/root/.local/share/pnpm/store", store)
        .with_directory("/repo", tree, exclude=[".git"])
        .with_workdir("/repo")
        .with_exec(["pnpm", "install", "--frozen-lockfile"])
        .with_exec(["pnpm", "typecheck"])
        # ci.test.ts assumes the upstream monorepo layout and fails on this mirror.
        .with_exec(["pnpm", "exec", "vitest", "run", "--exclude", "test/ci.test.ts"])
    )
    await ctr.sync()


def pr_body(res: Result) -> str:
    out = [f"Upstream sync ({res.state}).", "", "### Upstream commits", "```", res.commits, "```"]
    out += ["### Upstream changes touching fork-patched files"]
    out += [f"- {f}" for f in res.fork_files_touched] or ["- none"]
    if res.conflicts:
        out += ["", "### Unresolved conflicts (Conductor agent resolving)"] + [f"- {f}" for f in res.conflicts]
    out += ["", "**Merge with \"Create a merge commit\"** (not squash/rebase) so upstream stays in main's ancestry."]
    out += ["", "See docs/upstream-sync.md. Human merges."]
    return "\n".join(out)


async def publish(res: Result) -> int:
    assert res.repo is not None
    token = dag.set_secret("gh-token", os.environ["GH_TOKEN"])
    ctr = res.repo.with_secret_variable("GH_TOKEN", token).with_env_variable("GH_REPO", FORK)
    url = f"https://github.com/{FORK}.git"

    exists = ctr.with_exec(["git", "ls-remote", "--exit-code", "--heads", url, res.branch], expect=ReturnType.ANY)
    if await exists.exit_code() != 0:  # keep an existing branch: it may hold an agent's resolution
        await ctr.with_exec(
            ["git", "-c", "credential.helper=", "-c", f"credential.helper={CRED_HELPER}", "push", url, f"HEAD:refs/heads/{res.branch}"]
        ).sync()

    ctr = ctr.with_new_file("/tmp/body.md", pr_body(res))
    find = await ctr.with_exec(
        ["gh", "api", "-X", "GET", f"repos/{FORK}/pulls", "-f", f"head={FORK.split('/')[0]}:{res.branch}", "-f", "state=open", "--jq", ".[0].number // empty"]
    ).stdout()
    number = find.strip()
    # `gh api` (not `gh pr create/edit`): gh 2.45's PR commands fail on the Projects (classic) sunset.
    if number:
        await ctr.with_exec(["gh", "api", "-X", "PATCH", f"repos/{FORK}/pulls/{number}", "-F", "body=@/tmp/body.md"]).sync()
    else:
        number = (
            await ctr.with_exec(
                ["gh", "api", "-X", "POST", f"repos/{FORK}/pulls", "-f", f"title=Sync upstream ({res.branch})",
                 "-f", f"head={res.branch}", "-f", "base=main", "-F", "body=@/tmp/body.md", "--jq", ".number"]
            ).stdout()
        ).strip()
        await ctr.with_exec(
            ["gh", "api", "-X", "POST", f"repos/{FORK}/issues/{number}/labels", "-f", "labels[]=upstream-sync"],
            expect=ReturnType.ANY,
        ).sync()
    print(f"PR #{number}: https://github.com/{FORK}/pull/{number}")
    return int(number)


async def resolve(res: Result) -> None:
    import json

    payload = json.dumps({"branch": res.branch, "conflicts": res.conflicts, "repo": FORK})
    hook = dag.set_secret("conductor-webhook", os.environ["CONDUCTOR_ROUTINE_WEBHOOK"])
    # Dagger caches exec results: bust the cache so a re-run really re-fires the webhook.
    out = await (
        git_base()
        .with_secret_variable("HOOK", hook)
        .with_env_variable("FIRED_AT", str(time.time()))
        .with_new_file("/tmp/payload.json", payload)
        .with_exec(
            ["sh", "-c", 'curl -sS -X POST "$HOOK" -H "Content-Type: application/json" '
             '-H "User-Agent: upstream-sync/1.0" -d @/tmp/payload.json -w "\\nHTTP %{http_code}\\n"']
        )
        .stdout()
    )
    # Keep the response: it is the only record of whether Conductor accepted the run.
    print(f"conductor webhook response: {out.strip()[:500]}")
    if not any(f"HTTP {c}" in out for c in ("200", "201", "202")):
        raise SystemExit("Conductor webhook did not accept the run")
    print("handed conflicts to Conductor routine")


async def main(cmd: str) -> None:
    async with dagger.connection(dagger.Config(log_output=sys.stderr)):
        res = await sync()
        print(f"state={res.state} branch={res.branch} conflicts={res.conflicts} fork-files={res.fork_files_touched}")
        if res.state == "noop":
            return
        if res.state == "clean":
            await verify(res)
        if cmd == "sync":
            return
        await publish(res)
        if res.state == "conflicts":
            await resolve(res)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("sync", "all"):
        sys.exit(__doc__)
    asyncio.run(main(sys.argv[1]))
