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
}

export type Pr = { number: number; url: string; state: string };

const PrListSchema = z.array(z.object({ number: z.number(), url: z.string(), state: z.string() }));
const ChecksSchema = z.array(z.object({ name: z.string(), bucket: z.string() }));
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

export type ChecksVerdict = { kind: "passed" } | { kind: "failed"; reason: string; failed: string[] } | { kind: "timed_out"; reason: string };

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

type Poll = { checks: { name: string; bucket: string }[] } | { waiting: string };

/** The PR's checks, from `gh pr checks`. */
async function prChecks(github: GitHub, pr: number): Promise<Poll> {
  // gh exits 8 while checks are pending; the JSON is printed either way.
  const result = await gh(github, ["pr", "checks", String(pr), "--json", "name,bucket"]);
  const checks = parse(ChecksSchema, result.stdout);
  return checks === null ? { waiting: `last poll failed: ${tail(result.stderr || result.stdout, 2)}` } : { checks };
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
  return { checks: rollup.statusCheckRollup.map((item) => ({ name: item.name ?? item.context ?? "", bucket: rollupBucket(item) })) };
}

/**
 * Polls the PR's checks until both required checks pass, one fails, or the wait runs out. With `headSha`,
 * only checks that belong to that commit, the PR's new head, are judged.
 */
export async function waitForChecks(github: GitHub, pr: number, headSha?: string): Promise<ChecksVerdict> {
  const now = github.now ?? Date.now;
  const deadline = now() + github.checksTimeoutMs;
  let seen = "no checks reported yet";
  for (;;) {
    const poll = headSha === undefined ? await prChecks(github, pr) : await headChecks(github, pr, headSha);
    if ("waiting" in poll) {
      // A poll that failed (GitHub unreachable, say), or that still shows the old commit, is not a failed check.
      seen = poll.waiting;
    } else {
      const verdict = judgeChecks(poll.checks);
      if (verdict !== null) return verdict;
      seen = poll.checks.map((c) => `${c.name}: ${c.bucket}`).join(", ") || seen;
    }
    if (now() >= deadline) return { kind: "timed_out", reason: `checks not finished after ${Math.round(github.checksTimeoutMs / 60_000)} min (${seen})` };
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
  return parse(StateSchema, (await gh(github, ["pr", "view", String(pr), "--json", "state"])).stdout)?.state === "MERGED";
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
