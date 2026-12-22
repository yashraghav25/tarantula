import { describe, expect, it } from "vitest";
import { CONNECT_ATTEMPTS, execRetryingConnection, isConnectionFailure, retryWaitMs } from "../src/builder/retry.ts";
import type { ExecResult } from "../src/crew/exec.ts";

const failed = (stderr: string): ExecResult => ({ code: 1, stdout: "", stderr });

describe("connection failures", () => {
  it.each([
    "fatal: unable to access 'https://github.com/a/b.git/': Failed to connect to github.com port 443 after 21040 ms: Could not connect to server",
    "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com",
    "error connecting to api.github.com",
    'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: i/o timeout',
  ])("recognises %j", (stderr) => {
    expect(isConnectionFailure(failed(stderr))).toBe(true);
  });

  it.each([
    "fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403",
    "remote: Permission to a/b.git denied to crew.",
    "GraphQL: Pull Request is not mergeable (mergePullRequest)",
    "HTTP 401: Bad credentials (https://api.github.com/graphql)",
  ])("does not treat an answer as a dropped connection: %j", (stderr) => {
    expect(isConnectionFailure(failed(stderr))).toBe(false);
  });

  it("waits 5 s, 10 s, 20 s, then 30 s between attempts, and the first wait can be made shorter", () => {
    expect(Array.from({ length: CONNECT_ATTEMPTS - 1 }, (_, i) => retryWaitMs(undefined, i + 1))).toEqual([5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000, 30_000]);
    expect([1, 2, 3, 4, 9].map((retry) => retryWaitMs(1, retry))).toEqual([1, 2, 4, 6, 6]);
  });

  it("connects on the tenth attempt", async () => {
    let calls = 0;
    const dropsNine = async (): Promise<ExecResult> => {
      calls++;
      return calls < 10 ? failed("error connecting to api.github.com") : { code: 0, stdout: "ok", stderr: "" };
    };
    expect(await execRetryingConnection(dropsNine, { command: "gh", args: [], cwd: "." }, 1)).toEqual({ code: 0, stdout: "ok", stderr: "" });
    expect(calls).toBe(10);
  });

  it("tries at most ten times, and only while the connection fails", async () => {
    let calls = 0;
    const dropping = async () => {
      calls++;
      return failed("error connecting to api.github.com");
    };
    expect(await execRetryingConnection(dropping, { command: "gh", args: [], cwd: "." }, 1)).toEqual(failed("error connecting to api.github.com"));
    expect(calls).toBe(10);

    calls = 0;
    const refused = async () => {
      calls++;
      return failed("HTTP 401: Bad credentials");
    };
    await execRetryingConnection(refused, { command: "gh", args: [], cwd: "." }, 1);
    expect(calls).toBe(1);
  });
});
