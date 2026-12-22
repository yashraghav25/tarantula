import { describe, expect, it } from "vitest";
import { execRetryingConnection, isConnectionFailure } from "../src/builder/retry.ts";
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

  it("tries at most three times, and only while the connection fails", async () => {
    let calls = 0;
    const dropping = async () => {
      calls++;
      return failed("error connecting to api.github.com");
    };
    await execRetryingConnection(dropping, { command: "gh", args: [], cwd: "." }, 1);
    expect(calls).toBe(3);

    calls = 0;
    const refused = async () => {
      calls++;
      return failed("HTTP 401: Bad credentials");
    };
    await execRetryingConnection(refused, { command: "gh", args: [], cwd: "." }, 1);
    expect(calls).toBe(1);
  });
});
