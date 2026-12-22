import { describe, expect, it } from "vitest";
import { waitForChecks, type ChecksWaitOptions, type GitHub } from "../src/builder/github.ts";
import type { Exec, ExecResult } from "../src/crew/exec.ts";

const SHA = "a".repeat(40);
const SONAR = "SonarCloud Code Analysis";
/** Virtual milliseconds that pass with each look at the checks, so the timings do not depend on the machine. */
const STEP = 10;
const NOT_STARTED = "0001-01-01T00:00:00Z";

type Run = { name: string; status: string; conclusion?: string; startedAt: string };
const passed = (name: string, startedAt = "2026-12-22T01:00:00Z"): Run => ({ name, status: "COMPLETED", conclusion: "SUCCESS", startedAt });
const failedRun = (name: string): Run => ({ name, status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-22T01:00:00Z" });
const running = (name: string, startedAt = "2026-12-22T01:10:00Z"): Run => ({ name, status: "IN_PROGRESS", startedAt });
const queued = (name: string): Run => ({ name, status: "QUEUED", startedAt: NOT_STARTED });

/** A run as `gh pr checks --json name,bucket,state,startedAt` prints it. */
function asGhCheck(run: Run) {
  let bucket = "pending";
  if (run.status === "COMPLETED") bucket = run.conclusion === "SUCCESS" ? "pass" : "fail";
  return { name: run.name, bucket, state: run.status === "COMPLETED" ? run.conclusion : run.status, startedAt: run.startedAt };
}

const ok = (value: unknown): ExecResult => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
const DROPPED: ExecResult = { code: 1, stdout: "", stderr: "error connecting to api.github.com" };

type FakeOptions = { state?: string; reopenFails?: boolean; dropAnswers?: boolean };

/** `gh` for PR 7 in memory. `script` gives the head commit's check runs from how often the PR was reopened and the time. */
function fakePr(script: (at: { reopens: number; t: number }) => Run[], options: FakeOptions = {}) {
  const pr = { state: options.state ?? "OPEN", reopens: 0, t: 0, closedAt: [] as number[] };
  const calls: string[] = [];
  const dropped = new Set<string>();
  const answer = (line: string): ExecResult => {
    if (options.dropAnswers !== true || dropped.has(line)) return ok("");
    dropped.add(line);
    return DROPPED;
  };
  const exec: Exec = async ({ args }) => {
    const line = args.join(" ");
    calls.push(line);
    if (line === "pr view 7 --json headRefOid,statusCheckRollup") {
      pr.t += STEP;
      return ok({ headRefOid: SHA, statusCheckRollup: script(pr).map((run) => ({ __typename: "CheckRun", ...run })) });
    }
    if (line === "pr checks 7 --json name,bucket,state,startedAt") {
      pr.t += STEP;
      return ok(script(pr).map(asGhCheck));
    }
    if (line === "pr view 7 --json state") return ok({ state: pr.state });
    if (line === "pr close 7") {
      pr.state = "CLOSED";
      pr.closedAt.push(pr.t);
      return answer(line);
    }
    if (line === "pr reopen 7") {
      if (options.reopenFails === true) return { code: 1, stdout: "", stderr: "GraphQL: Could not reopen the pull request. (reopenPullRequest)" };
      if (pr.state === "CLOSED") {
        pr.state = "OPEN";
        pr.reopens++;
      }
      return answer(line);
    }
    return { code: 1, stdout: "", stderr: `unknown gh ${line}` };
  };
  const reopened: string[] = [];
  const github: GitHub = { exec, repoDir: ".", pollMs: 1, checksTimeoutMs: 100, retryWaitMs: 1, now: () => pr.t, reopenTiming: { firstAfterMs: 40, pauseMs: 1, againAfterMs: 50 } };
  const onReopened = async (reason: string) => {
    reopened.push(reason);
  };
  const wait: ChecksWaitOptions = { headSha: SHA, onReopened };
  return { github, pr, calls, reopened, wait, onReopened };
}

describe("waiting for the required checks", () => {
  it("closes and reopens the PR when SonarQube's check has not appeared on the head commit, and the check appears after one reopen", async () => {
    const { github, pr, reopened, wait } = fakePr(({ reopens }) => (reopens === 0 ? [passed("tests")] : [passed("tests"), passed(SONAR)]));

    expect(await waitForChecks(github, 7, wait)).toEqual({ kind: "passed" });
    expect(pr.closedAt).toEqual([40]);
    expect(pr.state).toBe("OPEN");
    expect(reopened).toEqual([expect.stringMatching(/^check "SonarCloud Code Analysis" had not appeared on the head commit 0 s after the wait began; closed and reopened the PR to restart SonarQube Cloud's analysis \(1 of at most 2\)$/)]);
  });

  it("reopens it a second time when the check is still missing after the first reopen, and the check appears after two", async () => {
    const { github, pr, reopened, wait } = fakePr(({ reopens }) => (reopens < 2 ? [passed("tests")] : [passed("tests"), passed(SONAR)]));

    expect(await waitForChecks(github, 7, wait)).toEqual({ kind: "passed" });
    expect(pr.closedAt).toEqual([40, 90]);
    expect(reopened[1]).toMatch(/after the last reopen; .*\(2 of at most 2\)$/);
  });

  it("never reopens more than twice, and times out the full checks timeout after the last reopen when the check never appears", async () => {
    const { github, pr, wait } = fakePr(() => [passed("tests")]);

    const verdict = await waitForChecks(github, 7, wait);

    expect(verdict).toEqual({ kind: "timed_out", reason: expect.stringMatching(/since the PR was last reopened \(closed and reopened 2 times to restart SonarQube Cloud's analysis\)/) });
    expect(pr.closedAt).toEqual([40, 90]);
    expect(pr.state).toBe("OPEN");
    expect(pr.t).toBe(90 + github.checksTimeoutMs);
  });

  it("allows the full checks timeout again from a reopen", async () => {
    const { github, wait } = fakePr(({ reopens, t }) => (reopens === 1 && t >= 120 ? [passed("tests"), passed(SONAR)] : [passed("tests")]));
    const slowSecondReopen = { ...github, reopenTiming: { firstAfterMs: 40, pauseMs: 1, againAfterMs: 1_000 } };

    expect(await waitForChecks(slowSecondReopen, 7, wait)).toEqual({ kind: "passed" });
  });

  it("reopens nothing when another required check has already failed", async () => {
    const { github, pr, wait } = fakePr(() => [failedRun("tests"), queued(SONAR)]);

    expect(await waitForChecks(github, 7, wait)).toMatchObject({ kind: "failed", failed: ["tests"] });
    expect(pr.closedAt).toEqual([]);
  });

  it("reopens the PR once when SonarQube's check is only queued, also when polling gh pr checks", async () => {
    const { github, pr, reopened, onReopened } = fakePr(({ reopens }) => (reopens === 0 ? [passed("tests"), queued(SONAR)] : [passed("tests"), passed(SONAR)]));

    expect(await waitForChecks(github, 7, { onReopened })).toEqual({ kind: "passed" });
    expect(pr.closedAt).toEqual([40]);
    expect(reopened).toEqual([expect.stringMatching(/was still queued on the head commit/)]);
  });

  it("reopens nothing while SonarQube's check is running", async () => {
    const { github, pr, wait } = fakePr(({ t }) => [passed("tests"), t < 80 ? running(SONAR) : passed(SONAR)]);

    expect(await waitForChecks(github, 7, wait)).toEqual({ kind: "passed" });
    expect(pr.closedAt).toEqual([]);
  });

  it("judges the newest run of each check: an old passed run beside a newer running or queued one does not count as passed", async () => {
    const beside = (newer: Run) => fakePr(() => [passed("tests", "2026-12-22T01:00:00Z"), newer, passed(SONAR)]);

    for (const newer of [running("tests", "2026-12-22T01:10:00Z"), queued("tests")]) {
      const { github, pr, wait } = beside(newer);
      expect(await waitForChecks(github, 7, wait)).toMatchObject({ kind: "timed_out" });
      expect(pr.closedAt).toEqual([]);
    }
    const { github, wait } = fakePr(() => [failedRun("tests"), passed("tests", "2026-12-22T01:10:00Z"), passed(SONAR)]);
    expect(await waitForChecks(github, 7, wait)).toEqual({ kind: "passed" });
  });

  it("reopens nothing when the PR is not open", async () => {
    const { github, pr, calls, wait } = fakePr(() => [passed("tests")], { state: "CLOSED" });

    expect(await waitForChecks(github, 7, wait)).toMatchObject({ kind: "timed_out" });
    expect(pr.closedAt).toEqual([]);
    expect(pr.state).toBe("CLOSED");
    expect(calls.filter((line) => line === "pr view 7 --json state")).toHaveLength(1);
  });

  it("repeats neither call when GitHub dropped the answer after the change landed", async () => {
    const { github, pr, calls, wait } = fakePr(({ reopens }) => (reopens === 0 ? [passed("tests")] : [passed("tests"), passed(SONAR)]), { dropAnswers: true });

    expect(await waitForChecks(github, 7, wait)).toEqual({ kind: "passed" });
    expect([calls.filter((line) => line === "pr close 7"), calls.filter((line) => line === "pr reopen 7")].map((c) => c.length)).toEqual([1, 1]);
    expect(pr.state).toBe("OPEN");
  });

  it("says so when the PR cannot be reopened, for the caller to hand it to a person", async () => {
    const { github, reopened, wait } = fakePr(() => [passed("tests")], { reopenFails: true });

    expect(await waitForChecks(github, 7, wait)).toEqual({ kind: "reopen_failed", reason: expect.stringMatching(/^could not reopen PR #7 after closing it to restart SonarQube Cloud's analysis: gh pr reopen exited 1/) });
    expect(reopened).toEqual([]);
  });
});
