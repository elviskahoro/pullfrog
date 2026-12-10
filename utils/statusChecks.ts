import type { RestEndpointMethodTypes } from "@octokit/rest";
import type { ToolContext } from "../mcp/server.ts";
import { primaryRepoState } from "../toolState.ts";
import { log } from "./cli.ts";
import { countOutstandingPullfrogThreads } from "./outstandingThreads.ts";
import {
  APPROVAL_CHECK_NAME,
  createTerminalRunStatusCheck,
  failedRunConclusion,
  finalizeRunStatusCheck,
  GITHUB_ACTIONS_APP_SLUG,
  parseCheckRunId,
  RUN_STATUS_CHECK_NAME,
  type RunStatusCheckConclusion,
} from "./runStatusCheck.ts";

/**
 * post the `pullfrog` (run lifecycle) and `pullfrog-approval` (review verdict)
 * commit-status check-runs.
 *
 *   - `Pullfrog` is on by default (`Repo.statusChecks`). the server already created it
 *     `in_progress` at dispatch, so the work here is a PATCH to its terminal conclusion —
 *     see `runStatusCheck.ts` for why a second create would leave two contradictory rows.
 *     the terminal-create fallback covers a payload with no `checkRun` (older server
 *     build mid-rolling-deploy, or a workflow driven outside Pullfrog's dispatch path).
 *     a review that took in commits pushed mid-run also posts it on the head it reviewed
 *     (`mirrorRunStatusCheck`).
 *   - `pullfrog-approval` stays opt-in (`Repo.approvalCheck`, default off) and terminal-only:
 *     it asserts a review verdict, which only exists once a run produces one. anchored
 *     to the exact reviewed sha so a mid-run push leaves the new head unapproved until
 *     a follow-up re-review reports. a re-review that submits no review carries the
 *     prior verdict forward instead (see `carriedApproval`).
 *
 * best-effort throughout: a check-post failure (transient 5xx, closed PR, revoked
 * permission) must never flip the run's own outcome. the `workflow_run.completed` webhook
 * and both stuck-run reaper sweeps close out a check this function fails to finalize.
 */
export async function reportStatusChecks(
  ctx: ToolContext,
  params: { runSucceeded: boolean },
): Promise<void> {
  const event = ctx.payload.event;
  const pullNumber = event.issue_number;
  if (event.is_pr !== true || typeof pullNumber !== "number") return;
  // the check-run id is the authority, not the setting: if the server seeded a check, it
  // MUST be finalized even when this workflow opted out via `status_checks: disabled`.
  // the server never parses workflow YAML (it only sees `Repo.statusChecks`), so the
  // opt-out cannot prevent the seed — and a seeded check left `in_progress` because the
  // action declined to touch it is strictly worse than the check the user didn't want.
  const checkRunId = parseCheckRunId(ctx.payload.checkRun);
  if (
    checkRunId === undefined &&
    !ctx.payload.runStatusCheck &&
    !ctx.payload.approvalCheck
  )
    return;

  const usageLimited = ctx.toolState.usageLimited === true;
  const conclusion: RunStatusCheckConclusion = params.runSucceeded
    ? "success"
    : failedRunConclusion({
        usageLimited,
        failCheckOnUsageLimit: ctx.payload.failCheckOnUsageLimit,
      });
  const detailsUrl = ctx.runId
    ? `https://github.com/${ctx.repo.owner}/${ctx.repo.name}/actions/runs/${ctx.runId}`
    : undefined;
  const approval = ctx.toolState.approval;
  // a silent run has no progress comment, so a final report that is not a review — a
  // re-review's "no new review was warranted" — otherwise reaches nobody.
  const note =
    event.silent && !approval?.url ? ctx.toolState.lastProgressBody : undefined;

  const checkoutSha = primaryRepoState(ctx.toolState).checkoutSha;
  // the head this run's review covered: the last review's checkout, which a push answered inline
  // moves past the seeded check, or the checkout itself on a re-review that posted none.
  const reviewedSha = REVIEW_MODES.has(ctx.toolState.selectedMode ?? "")
    ? (approval?.sha ?? checkoutSha)
    : undefined;
  const runCheck = {
    octokit: ctx.octokit,
    owner: ctx.repo.owner,
    repo: ctx.repo.name,
    conclusion,
    detailsUrl,
    reviewUrl: approval?.url,
    note,
    usageLimited,
  };

  if (checkRunId !== undefined) {
    const seededSha = await finalizeRunStatusCheck({ ...runCheck, checkRunId })
      .then((sha) => {
        log.info(`» finalized ${RUN_STATUS_CHECK_NAME} check (${conclusion})`);
        return sha;
      })
      .catch((err) => {
        log.debug(
          `status checks: ${RUN_STATUS_CHECK_NAME} finalize failed: ${err}`,
        );
        return undefined;
      });
    if (
      params.runSucceeded &&
      seededSha &&
      reviewedSha &&
      reviewedSha !== seededSha
    ) {
      await mirrorRunStatusCheck(ctx, {
        ...runCheck,
        headSha: reviewedSha,
      }).catch((err) =>
        log.debug(
          `status checks: ${RUN_STATUS_CHECK_NAME} mirror failed: ${err}`,
        ),
      );
    }
  }

  // a re-review that submits no review records no verdict of its own, and neither does a
  // run that pushed commits (an autofix): both leave the head without a verdict.
  const pushedSha = ctx.toolState.pushedHeadSha;
  const carriesApproval =
    !approval &&
    (ctx.toolState.selectedMode === "IncrementalReview" ||
      pushedSha !== undefined);
  // everything below needs a head sha, which costs an API call — skip it when there is
  // nothing left to post.
  // a run that pushed is the exception to the clean-run gate: the pushed head is otherwise
  // left "Expected" forever, so it always gets a status, even when the run later failed.
  const pushedWithoutVerdict =
    !approval &&
    pushedSha !== undefined &&
    ctx.toolState.selectedMode !== "IncrementalReview";
  // a review that failed before recording a verdict leaves the head it was reviewing "Expected"
  // forever; a cancelled run never reaches here, so only the server-side reaper can cover it.
  // decision (#11): failed runs are covered here (neutral check). cancelled runs are out of the
  // action's reach (the process is killed), so the reaper / `workflow_run.completed` webhook in
  // `pullfrog/app` owns them: it should post the same neutral `pullfrog-approval` on the run's
  // head when it closes out a cancelled review run that left no verdict. tracked in #4.
  const failedReview =
    !params.runSucceeded &&
    !approval &&
    pushedSha === undefined &&
    REVIEW_MODES.has(ctx.toolState.selectedMode ?? "");
  const needsApprovalCheck =
    ctx.payload.approvalCheck &&
    (pushedWithoutVerdict ||
      failedReview ||
      (params.runSucceeded && (approval !== undefined || carriesApproval)));
  const needsFallbackRunCheck =
    ctx.payload.runStatusCheck && checkRunId === undefined;
  if (!needsApprovalCheck && !needsFallbackRunCheck) return;

  let headSha: string;
  try {
    const pr = await ctx.octokit.rest.pulls.get({
      owner: ctx.repo.owner,
      repo: ctx.repo.name,
      pull_number: pullNumber,
    });
    headSha = pr.data.head.sha;
  } catch (err) {
    log.debug(
      `status checks: failed to resolve PR #${pullNumber} head sha: ${err}`,
    );
    return;
  }

  if (needsFallbackRunCheck) {
    await createTerminalRunStatusCheck({
      ...runCheck,
      headSha: reviewedSha ?? checkoutSha ?? headSha,
    })
      .then(() =>
        log.info(`» posted ${RUN_STATUS_CHECK_NAME} check (${conclusion})`),
      )
      .catch((err) =>
        log.debug(
          `status checks: ${RUN_STATUS_CHECK_NAME} post failed: ${err}`,
        ),
      );
  }

  // only assert an approval verdict when the run cleanly completed. the verdict is
  // recorded before create_pull_request_review actually submits, so on a failed/crashed
  // run the review may not have landed — leave pullfrog-approval absent (the next run
  // resolves it) rather than post a stale verdict.
  if (!needsApprovalCheck) return;

  const verdict = approval
    ? {
        wouldApprove: approval.wouldApprove,
        sha: approval.sha ?? headSha,
        carriedLine: "",
      }
    : await (
        failedReview
          ? failedReviewVerdict(ctx)
          : carriedApproval(ctx, pullNumber, pushedSha)
      ).catch((err) => {
        log.debug(
          `status checks: ${APPROVAL_CHECK_NAME} carry-forward failed: ${err}`,
        );
        return undefined;
      });
  if (!verdict) return;
  const neutral = "neutral" in verdict && verdict.neutral === true;
  const neutralTitle = failedReview
    ? "Review did not complete"
    : "Fix pushed, re-review required";
  const neutralSummary = failedReview
    ? "The Pullfrog review run failed before it produced a verdict. Request a re-review to get one."
    : "Pullfrog pushed commits that no review covered. Request a re-review to get a verdict.";

  const createParams: RestEndpointMethodTypes["checks"]["create"]["parameters"] =
    {
      owner: ctx.repo.owner,
      repo: ctx.repo.name,
      name: APPROVAL_CHECK_NAME,
      head_sha: verdict.sha,
      status: "completed",
      conclusion: neutral
        ? "neutral"
        : verdict.wouldApprove
          ? "success"
          : "failure",
      output: {
        title: neutral
          ? neutralTitle
          : verdict.wouldApprove
            ? "Pullfrog would approve"
            : "Pullfrog would not approve",
        summary:
          (neutral
            ? neutralSummary
            : verdict.wouldApprove
              ? "Pullfrog has no outstanding review feedback on this PR."
              : "Pullfrog has outstanding review feedback or requested changes on this PR.") +
          verdict.carriedLine,
      },
    };
  if (detailsUrl) createParams.details_url = detailsUrl;
  await ctx.octokit.rest.checks
    .create(createParams)
    .then(() => log.info(`» posted ${APPROVAL_CHECK_NAME} check`))
    .catch((err) =>
      log.debug(`status checks: ${APPROVAL_CHECK_NAME} post failed: ${err}`),
    );
}

const REVIEW_MODES = new Set(["Review", "IncrementalReview"]);

/**
 * a review that took in commits pushed mid-run covered a head the seeded check is not on, and
 * the push dedup started no run there, so a required `pullfrog` check never reached it
 * (pullfrog/pullfrog#136). posted already terminal, since every backstop knows only the seeded
 * id. a Pullfrog row already on that head belongs to another run, which reports there itself.
 */
async function mirrorRunStatusCheck(
  ctx: ToolContext,
  params: Parameters<typeof createTerminalRunStatusCheck>[0],
): Promise<void> {
  const existing = await ctx.octokit.rest.checks.listForRef({
    owner: ctx.repo.owner,
    repo: ctx.repo.name,
    ref: params.headSha,
    check_name: RUN_STATUS_CHECK_NAME,
  });
  if (
    existing.data.check_runs.some(
      (run) => run.app?.slug !== GITHUB_ACTIONS_APP_SLUG,
    )
  )
    return;
  await createTerminalRunStatusCheck(params);
  log.info(
    `» posted ${RUN_STATUS_CHECK_NAME} check on reviewed head ${params.headSha.slice(0, 7)}`,
  );
}

/** a neutral status for a failed review, unless a verdict already exists on the head. */
async function failedReviewVerdict(ctx: ToolContext) {
  const sha = primaryRepoState(ctx.toolState).checkoutSha;
  if (!sha) return undefined;
  if ((await latestApprovalConclusion(ctx, sha)) !== undefined)
    return undefined;
  return { wouldApprove: false, neutral: true, sha, carriedLine: "" };
}

/**
 * the verdict for a re-review that submitted no review. recording none left a PR requiring
 * `pullfrog-approval` blocked on "Expected — Waiting for status to be reported" after every
 * base-branch merge. the verdict on `beforeSha` carries to the checked-out commit, and never
 * one from further back, which would approve changes no run reviewed. a rejection always
 * carries. an approval carries only when the agent declared this commit needs no review
 * (`no_review_needed`) and no Pullfrog finding is open: a run blocked mid-review also ends
 * on `report_progress`, so ending there proves nothing.
 */
async function carriedApproval(
  ctx: ToolContext,
  pullNumber: number,
  pushedSha?: string,
) {
  const primary = primaryRepoState(ctx.toolState);
  if (
    pushedSha !== undefined &&
    ctx.toolState.selectedMode !== "IncrementalReview"
  ) {
    return carriedRejectionAfterPush(ctx, primary.checkoutSha, pushedSha);
  }
  if (!primary.beforeSha || !primary.checkoutSha) return undefined;
  // never shadow a verdict a concurrent review already posted on this commit.
  if ((await latestApprovalConclusion(ctx, primary.checkoutSha)) !== undefined)
    return undefined;
  const prior = await latestApprovalConclusion(ctx, primary.beforeSha);
  if (prior === undefined) return undefined;
  const from = primary.beforeSha.slice(0, 7);
  if (prior !== "success") {
    const carriedLine = `\n\nNo review covered this commit, so the verdict on ${from} carries forward.`;
    return { wouldApprove: false, sha: primary.checkoutSha, carriedLine };
  }
  if (ctx.toolState.noReviewNeededSha !== primary.checkoutSha) return undefined;
  return {
    wouldApprove:
      (await countOutstandingPullfrogThreads(ctx, pullNumber)) === 0,
    sha: primary.checkoutSha,
    carriedLine: `\n\nPullfrog found nothing to review in the commits since ${from}.`,
  };
}

/*
 * decision (#12): autofix IS allowed to fire on a failing `pullfrog-approval` check. we do not
 * skip it: a failing verdict is the main thing worth fixing, and skipping would leave a rejected
 * head with nobody addressing it. the hang this causes (the pushed head never gets a verdict) is
 * handled here instead, by carrying the rejection / posting a neutral check on the pushed head.
 * revisit if the server-side trigger shows fix/re-review cycles that do not converge.
 */
/**
 * the verdict for a run that pushed commits without reviewing them. an autofix triggered by a
 * failing `pullfrog-approval` pushes a new head, and nothing re-reviews a bot push, so the
 * required check sat on "Expected — Waiting for status to be reported" forever. a rejection on
 * the commit the run started from carries onto the pushed head, so the block is visible and a
 * re-review clears it. an approval never carries: the pushed code was reviewed by nobody.
 */
async function carriedRejectionAfterPush(
  ctx: ToolContext,
  fromSha: string | undefined,
  pushedSha: string,
) {
  if (fromSha === pushedSha) return undefined;
  if ((await latestApprovalConclusion(ctx, pushedSha)) !== undefined)
    return undefined;
  const prior = fromSha
    ? await latestApprovalConclusion(ctx, fromSha)
    : undefined;
  if (!fromSha || prior === undefined || prior === "success") {
    // never leave the pushed head without a status: a neutral one is visibly not a verdict.
    log.info(
      `» pushed head ${pushedSha.slice(0, 7)} is not re-reviewed; posting a neutral ${APPROVAL_CHECK_NAME}`,
    );
    return {
      wouldApprove: false,
      neutral: true,
      sha: pushedSha,
      carriedLine: "",
    };
  }
  return {
    wouldApprove: false,
    neutral: false,
    sha: pushedSha,
    carriedLine: `\n\nThis run pushed commits that no review covered, so the verdict on ${fromSha.slice(0, 7)} carries forward. Request a re-review to clear it.`,
  };
}

/** the conclusion of the newest `pullfrog-approval` on `ref`, if one was posted. */
async function latestApprovalConclusion(ctx: ToolContext, ref: string) {
  const result = await ctx.octokit.rest.checks.listForRef({
    owner: ctx.repo.owner,
    repo: ctx.repo.name,
    ref,
    check_name: APPROVAL_CHECK_NAME,
    status: "completed",
  });
  // a workflow job of the same name posts as GitHub Actions — never a verdict Pullfrog issued.
  const latest = result.data.check_runs
    .filter((run) => run.app?.slug !== GITHUB_ACTIONS_APP_SLUG)
    .sort((a, b) =>
      (b.completed_at ?? "").localeCompare(a.completed_at ?? ""),
    )[0];
  return latest?.conclusion ?? undefined;
}
