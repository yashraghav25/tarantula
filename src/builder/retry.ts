/**
 * github.com drops connections, on some networks one attempt in three. A `git push`, `git fetch` or `gh` call that
 * failed because it could not connect is tried again, up to 10 attempts, waiting 5 s, 10 s, 20 s, then 30 s before
 * each of the rest (3 min 35 s in all), so a dropped connection does not lose a finished, paid-for build. Nothing
 * else is retried: a refusal, a conflict or a failed check is an answer, not a dropped connection.
 *
 * Retrying here is only for calls that are safe to repeat. Callers whose call may have reached GitHub
 * before the connection dropped (opening or merging a PR) look first; see github.ts.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { Exec, ExecRequest, ExecResult } from "../crew/exec.ts";

export const CONNECT_ATTEMPTS = 10;
/** The first wait; the later ones are multiples of it (RETRY_WAIT_STEPS). Callers pass a smaller one in tests. */
export const DEFAULT_RETRY_WAIT_MS = 5_000;
/** Each wait as a multiple of the first: 5 s, 10 s, 20 s, then 30 s for every retry after that. */
const RETRY_WAIT_STEPS = [1, 2, 4, 6] as const;

/** What git and gh print when they could not reach GitHub, or lost the connection. Lowercase. */
const CONNECTION_FAILURES = [
  "failed to connect to",
  "could not connect to server",
  "could not resolve host",
  "connection timed out",
  "operation timed out",
  "connection reset",
  "connection refused",
  "error connecting to",
  "dial tcp",
  "i/o timeout",
  "tls handshake timeout",
  "the remote end hung up unexpectedly",
];

export function isConnectionFailure(result: ExecResult): boolean {
  if (result.code === 0) return false;
  const text = `${result.stderr}\n${result.stdout}`.toLowerCase();
  return CONNECTION_FAILURES.some((phrase) => text.includes(phrase));
}

/** The wait in ms before retry `retry` (1-based), from the first wait `waitMs`: 1, 2, 4, then 6 times it. */
export function retryWaitMs(waitMs: number | undefined, retry: number): number {
  const step = RETRY_WAIT_STEPS[Math.min(Math.max(retry, 1), RETRY_WAIT_STEPS.length) - 1] ?? 1;
  return (waitMs ?? DEFAULT_RETRY_WAIT_MS) * step;
}

/** Waits before retry `retry` (1-based); see retryWaitMs. */
export async function waitBeforeRetry(waitMs: number | undefined, retry: number): Promise<void> {
  await sleep(retryWaitMs(waitMs, retry));
}

/** Runs the command, and again (up to CONNECT_ATTEMPTS in all) while it fails to connect. */
export async function execRetryingConnection(exec: Exec, request: ExecRequest, waitMs?: number): Promise<ExecResult> {
  let result = await exec(request);
  for (let retry = 1; retry < CONNECT_ATTEMPTS && isConnectionFailure(result); retry++) {
    await waitBeforeRetry(waitMs, retry);
    result = await exec(request);
  }
  return result;
}
