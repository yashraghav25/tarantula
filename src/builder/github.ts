/**
 * The Builder's pull-request path through the `gh` CLI: find or open the branch's PR, wait for the
 * required checks, look at what it touches, and merge it or hand it to a human. Every call goes through
 * Exec, so nothing here throws on a failed command: the caller gets a result to log.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { tail, type Exec, type ExecResult } from "../crew/exec.ts";
import { CONNECT_ATTEMPTS, execRetryingConnection, isConnectionFailure, waitBeforeRetry } from "./retry.ts";

/** The checks a crew PR must pass: SonarQube Cloud, and the test workflow in .github/workflows/tests.yml. */
export const REQUIRED_CHECKS = ["SonarCloud Code Analysis", "tests"] as const;
export const CREW_LABEL = "night-crew";
export const HUMAN_LABEL = "needs-human";

export interface GitHub {
  exec: Exec;
  /** The checkout gh runs in; it names the repository. */
  repoDir: string;
  pollMs: number;
  /** How long to wait for the required checks before giving up on this PR for tonight. */
  checksTimeoutMs: number;
  now?: () => number;
  /** The first wait before retrying a call that could not reach GitHub (5 s by default). */
  retryWaitMs?: number | undefined;
  /** When to close and reopen a PR whose SonarQube check has not appeared (REOPEN_TIMING by default). */
  reopenTiming?: Partial<ReopenTiming> | undefined;
}

/**
 * SonarQube Cloud's Automatic Analysis may analyse an older commit after a push to an open PR, so its check never
 * appears on the new head (https://stspg.io/0czvyfbbw3q4). Its workaround is to close the PR, wait, and reopen it.
 */
export interface ReopenTiming {
  /** How long the check may be missing or queued after the wait begins before the first reopen. */
  firstAfterMs: number;
  /** How long the PR stays closed. */
  pauseMs: number;
  /** How long the check may be missing or queued after the first reopen before the second. */
  againAfterMs: number;
}

export const REOPEN_TIMING: ReopenTiming = { firstAfterMs: 4 * 60_000, pauseMs: 30_000, againAfterMs: 5 * 60_000 };
export const MAX_REOPENS = 2;

export type Pr = { number: number; url: string; state: string };

const PrListSchema = z.array(z.object({ number: z.number(), url: z.string(), state: z.string() }));
const ChecksSchema = z.array(z.object({ name: z.string(), bucket: z.string(), state: z.string().optional(), startedAt: z.string().nullable().optional() }));
const FilesSchema = z.object({ files: z.array(z.object({ path: z.string() })) });
const StateSchema = z.object({ state: z.string() });

function parse<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const ghRequest = (github: GitHub, args: readonly string[]) => ({ command: "gh", args, cwd: github.repoDir, timeoutMs: 120_000 });

/** A gh call that is safe to repeat, retried while it cannot reach GitHub. */
async function gh(github: GitHub, args: readonly string[]): Promise<ExecResult> {
  return execRetryingConnection(github.exec, ghRequest(github, args), github.retryWaitMs);
}

/** A gh call that changes something on GitHub: run once; the caller looks before running it again. */
async function ghOnce(github: GitHub, args: readonly string[]): Promise<ExecResult> {
  return github.exec(ghRequest(github, args));
}

/**
 * Runs a call that changes something on GitHub. When it fails to connect it may still have landed, so
 * `landed` looks first; only when it did not is the call made again (up to CONNECT_ATTEMPTS in all).
 */
async function changeOnce<T>(github: GitHub, what: string, args: readonly string[], landed: () => Promise<T | null>): Promise<T | null> {
  for (let attempt = 1; ; attempt++) {
    const result = await ghOnce(github, args);
    if (result.code === 0) return null;
    if (!isConnectionFailure(result)) throw failed(what, result);
    const found = await landed();
    if (found !== null) return found;
    if (attempt >= CONNECT_ATTEMPTS) throw failed(what, result);
    await waitBeforeRetry(github.retryWaitMs, attempt);
  }
}

function failed(what: string, result: { code: number; stderr: string; stdout: string }): Error {
  return new Error(`${what} exited ${result.code}: ${tail(result.stderr || result.stdout, 8)}`);
}

/** Creates the crew's labels if they are missing; `--force` makes it safe to repeat. */
export async function ensureLabels(github: GitHub): Promise<void> {
  await gh(github, ["label", "create", CREW_LABEL, "--color", "5319e7", "--description", "Opened by the night crew", "--force"]);
  await gh(github, ["label", "create", HUMAN_LABEL, "--color", "d93f0b", "--description", "The crew stopped; a person must look", "--force"]);
}

/** The PR for a branch, in any state, so a restart never opens a second one. */
export async function findPr(github: GitHub, branch: string): Promise<Pr | null> {
  const result = await gh(github, ["pr", "list", "--head", branch, "--state", "all", "--json", "number,url,state", "--limit", "5"]);
  if (result.code !== 0) throw failed("gh pr list", result);
  const prs = parse(PrListSchema, result.stdout);
  if (prs === null) throw new Error(`gh pr list printed no PR list: ${tail(result.stdout, 4)}`);
  return prs[0] ?? null;
}

export async function openPr(github: GitHub, branch: string, title: string, body: string): Promise<Pr> {
  const existing = await findPr(github, branch);
  if (existing !== null) return existing;
  await ensureLabels(github);
  const args = ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body", body, "--label", CREW_LABEL];
  const landed = await changeOnce(github, "gh pr create", args, () => findPr(github, branch));
  if (landed !== null) return landed;
  const pr = await findPr(github, branch);
  if (pr === null) throw new Error(`gh pr create succeeded but no PR is listed for ${branch}`);
  return pr;
}

export type ChecksVerdict =
  | { kind: "passed" }
  | { kind: "failed"; reason: string; failed: string[] }
  | { kind: "timed_out"; reason: string }
  | { kind: "reopen_failed"; reason: string };

const SONAR_CHECK: string = REQUIRED_CHECKS[0];

/** One look at the required checks: passed, failed (naming every required check that did not pass), or still to come (null). */
export function judgeChecks(checks: readonly { name: string; bucket: string }[]): ChecksVerdict | null {
  const required = REQUIRED_CHECKS.map((name) => ({ name, bucket: checks.find((c) => c.name === name)?.bucket }));
  const bad = required.filter((c) => c.bucket === "fail" || c.bucket === "cancel");
  if (bad.length > 0) {
    return { kind: "failed", reason: bad.map((c) => `check "${c.name}" did not pass (${c.bucket})`).join("; "), failed: bad.map((c) => c.name) };
  }
  return required.every((c) => c.bucket === "pass") ? { kind: "passed" } : null;
}

const RollupSchema = z.object({
  headRefOid: z.string(),
  statusCheckRollup: z.array(
    z.looseObject({
      name: z.string().optional(),
      context: z.string().optional(),
      status: z.string().nullable().optional(),
      conclusion: z.string().nullable().optional(),
      state: z.string().nullable().optional(),
      startedAt: z.string().nullable().optional(),
      createdAt: z.string().nullable().optional(),
    }),
  ),
});
type RollupItem = z.infer<typeof RollupSchema>["statusCheckRollup"][number];

/** The `gh pr checks` bucket of one item of a PR's status check rollup (a check run or a commit status). */
export function rollupBucket(item: RollupItem): string {
  if (item.state !== undefined && item.state !== null) {
    const state = item.state.toUpperCase();
    if (state === "SUCCESS") return "pass";
    return state === "PENDING" || state === "EXPECTED" ? "pending" : "fail";
  }
  if ((item.status ?? "").toUpperCase() !== "COMPLETED") return "pending";
  const conclusion = (item.conclusion ?? "").toUpperCase();
  if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion)) return "pass";
  return conclusion === "CANCELLED" ? "cancel" : "fail";
}

/** One run of a check: `queued` until it starts; `startedAt` orders the runs of one check (Infinity before it starts). */
type CheckRun = { name: string; bucket: string; queued: boolean; startedAt: number };

type Poll = { checks: CheckRun[] } | { waiting: string };

function startedAtMs(value: string | null | undefined): number {
  const at = Date.parse(value ?? "");
  // gh prints the start of a run that has not started as Go's zero time, 0001-01-01.
  return Number.isFinite(at) && at > 0 ? at : Number.POSITIVE_INFINITY;
}

const isQueued = (bucket: string, progress: string | null | undefined): boolean => bucket === "pending" && (progress ?? "").toUpperCase() !== "IN_PROGRESS";

/** The newest run of each check: reopening a PR runs `tests` again on the same commit, beside its earlier run. */
function newestRuns(runs: readonly CheckRun[]): CheckRun[] {
  const newest = new Map<string, CheckRun>();
  for (const run of runs) {
    const kept = newest.get(run.name);
    if (kept === undefined || run.startedAt >= kept.startedAt) newest.set(run.name, run);
  }
  return [...newest.values()];
}

/** The PR's checks, from `gh pr checks`. */
async function prChecks(github: GitHub, pr: number): Promise<Poll> {
  // gh exits 8 while checks are pending; the JSON is printed either way.
  const result = await gh(github, ["pr", "checks", String(pr), "--json", "name,bucket,state,startedAt"]);
  const checks = parse(ChecksSchema, result.stdout);
  if (checks === null) return { waiting: `last poll failed: ${tail(result.stderr || result.stdout, 2)}` };
  return { checks: checks.map((c) => ({ name: c.name, bucket: c.bucket, queued: isQueued(c.bucket, c.state), startedAt: startedAtMs(c.startedAt) })) };
}

/**
 * The checks of the PR's head commit, only once that head is `sha`. Until GitHub shows the new head, the
 * checks it reports belong to an older commit and never count.
 */
async function headChecks(github: GitHub, pr: number, sha: string): Promise<Poll> {
  const result = await gh(github, ["pr", "view", String(pr), "--json", "headRefOid,statusCheckRollup"]);
  const rollup = parse(RollupSchema, result.stdout);
  if (rollup === null) return { waiting: `last poll failed: ${tail(result.stderr || result.stdout, 2)}` };
  if (rollup.headRefOid !== sha) return { waiting: `the PR still shows commit ${rollup.headRefOid.slice(0, 7)}, not ${sha.slice(0, 7)}` };
  const checks = rollup.statusCheckRollup.map((item) => {
    const bucket = rollupBucket(item);
    return { name: item.name ?? item.context ?? "", bucket, queued: isQueued(bucket, item.status), startedAt: startedAtMs(item.startedAt ?? item.createdAt) };
  });
  return { checks };
}

/** A durable note that the crew closed the PR and has not reopened it yet, so a resumed wait reopens it first. */
export interface ClosedMark {
  isSet(): Promise<boolean>;
  set(): Promise<void>;
  clear(): Promise<void>;
}

export interface ChecksWaitOptions {
  /** Judge only checks that belong to this commit, the PR's new head. */
  headSha?: string;
  closedMark?: ClosedMark;
  /** Told of each reopen, with the reason. */
  onReopened?: (reason: string) => Promise<void>;
}

type Wait = {
  github: GitHub;
  pr: number;
  options: ChecksWaitOptions;
  timing: ReopenTiming;
  now: () => number;
  /** The wait began, or the PR was last reopened: the reopen timings and the checks timeout count from here. */
  since: number;
  reopens: number;
  sonarStarted: boolean;
  mayReopen: boolean;
  seen: string;
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const duration = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);

/** The PR's state (OPEN, CLOSED or MERGED), or null when it could not be read. */
async function prState(github: GitHub, pr: number): Promise<string | null> {
  return parse(StateSchema, (await gh(github, ["pr", "view", String(pr), "--json", "state"])).stdout)?.state ?? null;
}

/** Reopens the PR (gh does nothing to one that is open) and clears the mark; returns why it could not, or null. */
async function ensureOpen(github: GitHub, pr: number, options: ChecksWaitOptions): Promise<string | null> {
  try {
    await changeOnce(github, "gh pr reopen", ["pr", "reopen", String(pr)], async () => ((await prState(github, pr)) === "OPEN" ? true : null));
  } catch (error) {
    return `could not reopen PR #${pr} after closing it to restart SonarQube Cloud's analysis: ${errorText(error)}`;
  }
  await options.closedMark?.clear();
  return null;
}

async function closeAndReopen(wait: Wait): Promise<string | null> {
  const { github, pr, options } = wait;
  await options.closedMark?.set();
  try {
    await changeOnce(github, "gh pr close", ["pr", "close", String(pr)], async () => ((await prState(github, pr)) === "CLOSED" ? true : null));
  } catch (error) {
    const reopenProblem = await ensureOpen(github, pr, options);
    return reopenProblem ?? `could not close PR #${pr} to restart SonarQube Cloud's analysis: ${errorText(error)}`;
  }
  await sleep(wait.timing.pauseMs);
  return ensureOpen(github, pr, options);
}

/** Reopens a PR the crew closed and was stopped before reopening. Returns whether it reopened it, or why it could not. */
async function reopenIfLeftClosed(github: GitHub, pr: number, options: ChecksWaitOptions): Promise<boolean | string> {
  const mark = options.closedMark;
  if (mark === undefined || !(await mark.isSet())) return false;
  const state = await prState(github, pr);
  if (state === "OPEN" || state === "MERGED") {
    await mark.clear();
    return false;
  }
  const problem = await ensureOpen(github, pr, options);
  if (problem !== null) return problem;
  await options.onReopened?.(`the crew was stopped after closing PR #${pr} to restart SonarQube Cloud's analysis, before it reopened it`);
  return true;
}

/** Why SonarQube's check is overdue and the PR should be closed and reopened now, or null. */
function reopenReason(wait: Wait, sonar: CheckRun | undefined): string | null {
  const after = wait.reopens === 0 ? wait.timing.firstAfterMs : wait.timing.againAfterMs;
  if (!wait.mayReopen || wait.sonarStarted || wait.reopens >= MAX_REOPENS || wait.now() - wait.since < after) return null;
  const how = sonar === undefined ? "had not appeared" : "was still queued";
  const since = wait.reopens === 0 ? "the wait began" : "the last reopen";
  return `check "${SONAR_CHECK}" ${how} on the head commit ${duration(after)} after ${since}`;
}

async function reopen(wait: Wait, reason: string): Promise<ChecksVerdict | null> {
  const state = await prState(wait.github, wait.pr);
  if (state !== "OPEN") {
    if (state !== null) wait.mayReopen = false;
    return null;
  }
  const problem = await closeAndReopen(wait);
  if (problem !== null) return { kind: "reopen_failed", reason: problem };
  wait.reopens++;
  wait.since = wait.now();
  wait.sonarStarted = false;
  await wait.options.onReopened?.(`${reason}; closed and reopened the PR to restart SonarQube Cloud's analysis (${wait.reopens} of at most ${MAX_REOPENS})`);
  return null;
}

/** One look at the checks: a verdict, or null to look again. */
async function pollOnce(wait: Wait): Promise<ChecksVerdict | null> {
  const { github, pr, options } = wait;
  const poll = options.headSha === undefined ? await prChecks(github, pr) : await headChecks(github, pr, options.headSha);
  if ("waiting" in poll) {
    // A poll that failed (GitHub unreachable, say), or that still shows the old commit, is not a failed check.
    wait.seen = poll.waiting;
    return null;
  }
  const checks = newestRuns(poll.checks);
  const verdict = judgeChecks(checks);
  if (verdict !== null) return verdict;
  wait.seen = checks.map((c) => `${c.name}: ${c.bucket}`).join(", ") || wait.seen;
  const sonar = checks.find((c) => c.name === SONAR_CHECK);
  if (sonar !== undefined && !sonar.queued) wait.sonarStarted = true;
  const reason = reopenReason(wait, sonar);
  return reason === null ? null : reopen(wait, reason);
}

function timedOutReason(wait: Wait): string {
  const minutes = Math.round(wait.github.checksTimeoutMs / 60_000);
  const times = wait.reopens === 1 ? "once" : `${wait.reopens} times`;
  const reopened = wait.reopens === 0 ? "" : ` since the PR was last reopened (closed and reopened ${times} to restart SonarQube Cloud's analysis)`;
  return `checks not finished after ${minutes} min${reopened} (${wait.seen})`;
}

/**
 * Polls the PR's checks until both required checks pass, one fails, or the wait runs out, judging the newest run of
 * each. With `headSha`, only checks that belong to that commit, the PR's new head, are judged. When SonarQube's check
 * has not appeared on the head, or is only queued, the PR is closed and reopened (at most MAX_REOPENS times), and each
 * reopen allows the full checks timeout again.
 */
export async function waitForChecks(github: GitHub, pr: number, options: ChecksWaitOptions = {}): Promise<ChecksVerdict> {
  const now = github.now ?? Date.now;
  const leftClosed = await reopenIfLeftClosed(github, pr, options);
  if (typeof leftClosed === "string") return { kind: "reopen_failed", reason: leftClosed };
  const timing = { ...REOPEN_TIMING, ...github.reopenTiming };
  const wait: Wait = { github, pr, options, timing, now, since: now(), reopens: leftClosed ? 1 : 0, sonarStarted: false, mayReopen: true, seen: "no checks reported yet" };
  for (;;) {
    const verdict = await pollOnce(wait);
    if (verdict !== null) return verdict;
    if (now() >= wait.since + github.checksTimeoutMs) return { kind: "timed_out", reason: timedOutReason(wait) };
    await sleep(github.pollMs);
  }
}

export async function prFiles(github: GitHub, pr: number): Promise<string[]> {
  const result = await gh(github, ["pr", "view", String(pr), "--json", "files"]);
  const parsed = parse(FilesSchema, result.stdout);
  if (result.code !== 0 || parsed === null) throw failed("gh pr view --json files", result);
  return parsed.files.map((f) => f.path);
}

/** The files a PR touches outside the allowed folders. */
export function outsideScope(files: readonly string[], allowedPrefixes: readonly string[]): string[] {
  return files.filter((file) => !allowedPrefixes.some((prefix) => file.startsWith(prefix)));
}

async function isMerged(github: GitHub, pr: number): Promise<boolean> {
  return (await prState(github, pr)) === "MERGED";
}

/** Squash-merges the PR unless it is merged already, looking again before retrying a merge that dropped. */
export async function mergePr(github: GitHub, pr: number): Promise<void> {
  if (await isMerged(github, pr)) return;
  // No --delete-branch: gh would then remove the branch's worktree itself, and Git for Windows follows its
  // node_modules junction and deletes the checkout's packages. The branch is deleted after removeWorktree (ship.ts).
  await changeOnce(github, "gh pr merge", ["pr", "merge", String(pr), "--squash"], async () => ((await isMerged(github, pr)) ? true : null));
}

/** Leaves the PR open for a person: the needs-human label and a comment saying why. */
export async function handToHuman(github: GitHub, pr: number, reason: string): Promise<void> {
  await ensureLabels(github);
  const labelled = await gh(github, ["pr", "edit", String(pr), "--add-label", HUMAN_LABEL]);
  if (labelled.code !== 0) throw failed("gh pr edit --add-label", labelled);
  await gh(github, ["pr", "comment", String(pr), "--body", `The night crew stopped here: ${reason}`]);
}
