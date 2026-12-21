/**
 * The Builder's pull-request path through the `gh` CLI: find or open the branch's PR, wait for the
 * required checks, look at what it touches, and merge it or hand it to a human. Every call goes through
 * Exec, so nothing here throws on a failed command: the caller gets a result to log.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { tail, type Exec } from "../crew/exec.ts";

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

async function gh(github: GitHub, args: readonly string[]) {
  return github.exec({ command: "gh", args, cwd: github.repoDir, timeoutMs: 120_000 });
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
  const created = await gh(github, ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body", body, "--label", CREW_LABEL]);
  if (created.code !== 0) throw failed("gh pr create", created);
  const pr = await findPr(github, branch);
  if (pr === null) throw new Error(`gh pr create succeeded but no PR is listed for ${branch}`);
  return pr;
}

export type ChecksVerdict = { kind: "passed" } | { kind: "failed"; reason: string } | { kind: "timed_out"; reason: string };

/** One look at the required checks: passed, failed, or still to come (null). */
export function judgeChecks(checks: readonly { name: string; bucket: string }[]): ChecksVerdict | null {
  const required = REQUIRED_CHECKS.map((name) => ({ name, bucket: checks.find((c) => c.name === name)?.bucket }));
  const bad = required.find((c) => c.bucket === "fail" || c.bucket === "cancel");
  if (bad !== undefined) return { kind: "failed", reason: `check "${bad.name}" did not pass (${bad.bucket})` };
  return required.every((c) => c.bucket === "pass") ? { kind: "passed" } : null;
}

/** Polls the PR's checks until both required checks pass, one fails, or the wait runs out. */
export async function waitForChecks(github: GitHub, pr: number): Promise<ChecksVerdict> {
  const now = github.now ?? Date.now;
  const deadline = now() + github.checksTimeoutMs;
  let seen = "no checks reported yet";
  for (;;) {
    // gh exits 8 while checks are pending; the JSON is printed either way.
    const result = await gh(github, ["pr", "checks", String(pr), "--json", "name,bucket"]);
    const checks = parse(ChecksSchema, result.stdout);
    if (checks !== null) {
      const verdict = judgeChecks(checks);
      if (verdict !== null) return verdict;
      seen = checks.map((c) => `${c.name}: ${c.bucket}`).join(", ") || seen;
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

/** Squash-merges the PR unless it is merged already. */
export async function mergePr(github: GitHub, pr: number): Promise<void> {
  const state = parse(StateSchema, (await gh(github, ["pr", "view", String(pr), "--json", "state"])).stdout);
  if (state?.state === "MERGED") return;
  const merged = await gh(github, ["pr", "merge", String(pr), "--squash", "--delete-branch"]);
  if (merged.code !== 0) throw failed("gh pr merge", merged);
}

/** Leaves the PR open for a person: the needs-human label and a comment saying why. */
export async function handToHuman(github: GitHub, pr: number, reason: string): Promise<void> {
  await ensureLabels(github);
  const labelled = await gh(github, ["pr", "edit", String(pr), "--add-label", HUMAN_LABEL]);
  if (labelled.code !== 0) throw failed("gh pr edit --add-label", labelled);
  await gh(github, ["pr", "comment", String(pr), "--body", `The night crew stopped here: ${reason}`]);
}
