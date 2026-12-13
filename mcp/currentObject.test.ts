import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { CloseCurrent } from "./currentObject.ts";
import { buildOrchestratorTools, type ToolContext } from "./server.ts";

// regression for reflex-starter-template#121: a PR was closed with no explanation
describe("CloseCurrent", () => {
  it("rejects a close with no comment", () => {
    expect(CloseCurrent({ state_reason: "not_planned" })).toBeInstanceOf(
      type.errors,
    );
  });

  it("rejects an empty comment", () => {
    expect(
      CloseCurrent({ comment: "", state_reason: "not_planned" }),
    ).toBeInstanceOf(type.errors);
  });

  it("accepts a close with an explanation", () => {
    expect(
      CloseCurrent({ comment: "duplicate of #5", state_reason: "duplicate" }),
    ).not.toBeInstanceOf(type.errors);
  });
});

// regression for linear-inbox#468: a gate run closed the PR it reviewed
describe("structured-output run tool list", () => {
  const banned = [
    "close_current",
    "reopen_current",
    "gh",
    "push_branch",
    "push_tags",
    "delete_branch",
    "create_pull_request",
    "update_pull_request_body",
    "commit_changes",
  ];
  const ctx = {
    ghToken: "x",
    repo: { owner: "o", name: "r" },
    signedCommits: true,
    agentId: "claude",
    apiToken: undefined,
    xrepo: false,
    repoIntelligence: undefined,
    payload: { event: { trigger: "pull_request", is_pr: true }, shell: "disabled" },
    askModels: { models: [] },
  } as unknown as ToolContext;

  it("has no state-changing tool", () => {
    const names = buildOrchestratorTools(ctx, { type: "object" }).map((t) => t.name);
    for (const name of banned) expect(names).not.toContain(name);
    expect(names).toContain("create_pull_request_review");
  });

  it("still has them without an output schema", () => {
    const names = buildOrchestratorTools(ctx).map((t) => t.name);
    expect(names).toContain("close_current");
    expect(names).toContain("push_branch");
  });
});
