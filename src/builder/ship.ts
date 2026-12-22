/**
 * The crew's one path to main, shared by extractor builds and the end-of-shift data commit: commit the
 * worktree, push the branch, find or open its PR (labelled night-crew), wait for the required checks, and
 * squash-merge only when they pass and the PR touches nothing outside its allowed folders. Otherwise the PR
 * stays open with the needs-human label and the reason. Every side effect is a journaled step.
 */
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@future-agi/omega-core";
import type { Exec } from "../crew/exec.ts";
import type { RunLog } from "../runlog.ts";
import type { StepRunner } from "../shift/steps.ts";
import { handToHuman, mergePr, openPr, outsideScope, prFiles, waitForChecks, type ChecksWaitOptions, type ClosedMark, type GitHub } from "./github.ts";
import { commitAll, deleteLocalBranch, deleteRemoteBranch, fastForwardMain, pushBranch, removeWorktree, writeFiles, type BranchDeletion, type WorktreeRemoval } from "./worktree.ts";

export type ShipStatus = "merged" | "needs_human" | "failed" | "budget_reached" | "skipped";

export interface ShipOutcome {
  status: ShipStatus;
  reason: string;
  branch: string | null;
  pr: number | null;
  [key: string]: string | number | boolean | null;
}

export interface ShipDeps {
  repoDir: string;
  exec: Exec;
  github: GitHub;
  steps: StepRunner;
  log: RunLog;
}

export interface ShipRequest {
  /** Journal key prefix, unique per branch and attempt. */
  keyPrefix: string;
  agent: string;
  target: string | null;
  branch: string;
  worktree: string;
  message: string;
  title: string;
  body: string;
  /** Folders the PR may touch, e.g. ["src/extractors/", "test/"]. */
  scope: readonly string[];
  /**
   * When the worktree matches main: a skip with this reason (the worktree is removed). Without it, a
   * worktree that changed nothing is a failure.
   */
  skipWhenUnchanged?: string;
}

/** The checks' verdict as journaled: `failed` names the required checks that did not pass. */
export type ChecksStep = { kind: string; reason: string; failed?: string[] };

/** A pushed branch with its PR and the verdict of its required checks, not yet merged or handed on. */
export type Review = { kind: "review"; sha: string; pr: number; checks: ChecksStep };

const stepper = (deps: ShipDeps, req: ShipRequest) => <T extends JsonValue>(name: string, work: () => Promise<T>) => deps.steps(`${req.keyPrefix}:${name}`, work);
const noter = (deps: ShipDeps, req: ShipRequest) => (name: string, outcome: string, detail: Record<string, string | number | boolean | null>) =>
  deps.log({ agent: req.agent, step: name, target: req.target, outcome, detail: { branch: req.branch, ...detail }, cost_usd: 0 });
const gitOf = (deps: ShipDeps) => ({ exec: deps.exec, repoDir: deps.repoDir, retryWaitMs: deps.github.retryWaitMs });

/** `.crew/closed-pr-<n>` in the worktree, while the crew has closed PR n to restart SonarQube's analysis and not reopened it. */
function closedMark(worktree: string, pr: number): ClosedMark {
  const name = `.crew/closed-pr-${pr}`;
  const path = join(worktree, name);
  return {
    isSet: async () => existsSync(path),
    set: () => writeFiles(worktree, { [name]: "closed to restart SonarQube Cloud's analysis\n" }),
    clear: () => rm(path, { force: true }),
  };
}

/** Removes the branch's worktree; a worktree left in place is logged with the reason, never thrown. */
async function cleanUp(deps: ShipDeps, req: ShipRequest): Promise<void> {
  const removal = await removeWorktree(gitOf(deps), req.worktree);
  if (!removal.removed) await noter(deps, req)("worktree", "left", { worktree: req.worktree, reason: removal.reason });
}

/**
 * After a merge: removes the worktree, then deletes the branch here and then on GitHub, each a journaled step
 * so a resumed shift carries on where it stopped. A worktree left in place keeps its local branch, and with it
 * the branch on GitHub. Nothing here changes the build's outcome: what could not be done is logged.
 */
async function cleanUpAfterMerge(deps: ShipDeps, req: ShipRequest): Promise<void> {
  const step = stepper(deps, req);
  const note = noter(deps, req);
  const git = gitOf(deps);
  const removal = await step<WorktreeRemoval>("remove-worktree", async () => {
    const removed = await removeWorktree(git, req.worktree);
    if (!removed.removed) await note("worktree", "left", { worktree: req.worktree, reason: removed.reason });
    return removed;
  });
  if (!removal.removed) return;
  const deletions = [
    ["local", deleteLocalBranch],
    ["GitHub", deleteRemoteBranch],
  ] as const;
  for (const [where, deleteBranch] of deletions) {
    await step<BranchDeletion>(`delete-branch-${where.toLowerCase()}`, async () => {
      const deleted = await deleteBranch(git, req.branch);
      if (!deleted.deleted) await note("branch", "kept", { where, reason: deleted.reason });
      return deleted;
    });
  }
}

export async function shipBranch(deps: ShipDeps, req: ShipRequest): Promise<ShipOutcome> {
  const review = await pushForReview(deps, req);
  return review.kind === "done" ? review.outcome : settle(deps, req, review);
}

/**
 * Commits the worktree, pushes the branch, finds or opens its PR and waits for the required checks. With
 * `headOnly` (a push after a fix attempt), only checks that belong to the new head commit are judged.
 */
export async function pushForReview(
  deps: ShipDeps,
  req: ShipRequest,
  options: { headOnly?: boolean; unchangedFrom?: string; pr?: number } = {},
): Promise<Review | { kind: "done"; outcome: ShipOutcome }> {
  const step = stepper(deps, req);
  const note = noter(deps, req);
  const git = gitOf(deps);

  const sha = await step<string | null>("commit", () => commitAll(git, req.worktree, req.message));
  if (sha === null && req.skipWhenUnchanged !== undefined) {
    await cleanUp(deps, req);
    return { kind: "done", outcome: { status: "skipped", reason: req.skipWhenUnchanged, branch: req.branch, pr: null } };
  }
  if (sha === null || sha === options.unchangedFrom) return { kind: "done", outcome: { status: "failed", reason: "nothing changed in the worktree", branch: req.branch, pr: null } };
  await step<boolean>("push", async () => {
    await pushBranch(git, req.worktree, req.branch);
    return true;
  });
  // A push after a fix attempt goes to the PR the branch already has.
  const pr = options.pr ?? await step<number>("pr", async () => {
    const opened = await openPr(deps.github, req.branch, req.title, req.body);
    await note("pr", "opened", { pr: opened.number, url: opened.url });
    return opened.number;
  });
  const checks = await step<ChecksStep>("checks", async () => {
    const wait: ChecksWaitOptions = {
      closedMark: closedMark(req.worktree, pr),
      onReopened: async (reason) => {
        await note("checks", "reopened", { pr, reason });
      },
    };
    const verdict = await waitForChecks(deps.github, pr, options.headOnly === true ? { ...wait, headSha: sha } : wait);
    const reason = verdict.kind === "passed" ? "all required checks passed" : verdict.reason;
    await note("checks", verdict.kind, { pr, reason, sha, head_only: options.headOnly === true });
    return verdict.kind === "failed" ? { kind: verdict.kind, reason, failed: verdict.failed } : { kind: verdict.kind, reason };
  });
  return { kind: "review", sha, pr, checks };
}

/**
 * Ends a review: squash-merges when the checks passed and the PR stays inside its folders, otherwise hands
 * the PR to a person with the reason (`reason` replaces the checks' own when given).
 */
export async function settle(deps: ShipDeps, req: ShipRequest, review: Review, reasonOverride?: string): Promise<ShipOutcome> {
  const step = stepper(deps, req);
  const git = gitOf(deps);
  const { pr, checks } = review;
  const outside = await step<string[]>("scope", async () => outsideScope(await prFiles(deps.github, pr), req.scope));
  if (reasonOverride !== undefined || checks.kind !== "passed" || outside.length > 0) {
    const reason = reasonOverride ?? (checks.kind === "passed" ? `it changes files outside ${req.scope.join(" and ")}: ${outside.join(", ")}` : checks.reason);
    await step<boolean>("needs-human", async () => {
      await handToHuman(deps.github, pr, reason);
      return true;
    });
    return { status: "needs_human", reason, branch: req.branch, pr };
  }
  await step<boolean>("merge", async () => {
    await mergePr(deps.github, pr);
    return true;
  });
  const main = await step<{ ok: boolean; detail: string }>("main", () => fastForwardMain(git));
  await cleanUpAfterMerge(deps, req);
  const reason = main.ok ? "merged; local main is up to date" : `merged, but local main could not fast-forward: ${main.detail}`;
  return { status: "merged", reason, branch: req.branch, pr, main_updated: main.ok };
}
