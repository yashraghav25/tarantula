/**
 * github.com drops connections now and then. A `git push`, `git fetch` or `gh` call that failed because it
 * could not connect is tried again, up to 3 attempts with a short, growing wait. Nothing else is retried:
 * a refusal, a conflict or a failed check is an answer, not a dropped connection.
 *
 * Retrying here is only for calls that are safe to repeat. Callers whose call may have reached GitHub
 * before the connection dropped (opening or merging a PR) look first; see github.ts.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { Exec, ExecRequest, ExecResult } from "../crew/exec.ts";

export const CONNECT_ATTEMPTS = 3;
export const DEFAULT_RETRY_WAIT_MS = 5_000;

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

/** The wait before retry `retry` (1 or 2): `waitMs`, then twice that. */
export async function waitBeforeRetry(waitMs: number | undefined, retry: number): Promise<void> {
  await sleep((waitMs ?? DEFAULT_RETRY_WAIT_MS) * retry);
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
