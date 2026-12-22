/**
 * A whole shift without the network: a temporary git repository (with an `alpha` extractor already on main),
 * a fake web, a fake Gatekeeper that clears alpha and beta, a fake Tirion that writes beta's extractor, and a
 * fake `gh`. Every request, Tirion call and PR is appended to a file in the work dir, so a test can count them
 * across a killed process and its restart.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execCommand } from "../../src/crew/exec.ts";
import { CrewModels } from "../../src/crew/models.ts";
import type { PoliteGet } from "../../src/fetch/polite.ts";
import { writeLastDecision } from "../../src/gatekeeper/decisions.ts";
import { createRunLog, type RunLog } from "../../src/runlog.ts";
import type { RunShiftOptions } from "../../src/shift/durable.ts";
import { newShiftPlan, type ShiftPlan } from "../../src/shift/plan.ts";
import type { Target } from "../../src/targets.ts";
import type { TirionBuilds } from "../../src/builder/tirion-build.ts";
import { fakeGh, fakeTirion } from "./fake-github.ts";

export const EXTRACTOR = `export function extract({ pages, seenDate }) {
  return pages.flatMap((page) => JSON.parse(page.body).items.map((item) => ({ model: item.model, source_url: page.url, seen_date: seenDate })));
}
`;

const target = (id: string): Target => ({ id, kind: "api", url: `https://${id}.example/prices`, terms_url: `https://${id}.example/terms`, fields: ["model"], min_delay_seconds: 0 });
export const SHIFT_TARGETS: readonly Target[] = [target("alpha"), target("beta"), target("gamma")];

/** alpha (with an extractor on main), beta and gamma, then t02..tN: `toBuild` cleared targets without an extractor. */
export function shiftTargets(toBuild = 1): Target[] {
  const extra = Array.from({ length: Math.max(0, toBuild - 1) }, (_, i) => target(`t${String(i + 2).padStart(2, "0")}`));
  return [...SHIFT_TARGETS, ...extra];
}

const git = (cwd: string, ...args: string[]) => execCommand({ command: "git", args: ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], cwd });

const repoPath = (dir: string): string => join(dir, "repo");

/** Creates the test repository at repoPath(dir) unless it exists (the restarted half of a kill test). */
async function ensureRepo(dir: string, alphaExtractor = EXTRACTOR): Promise<void> {
  const repo = repoPath(dir);
  if (existsSync(join(repo, ".git"))) return;
  await mkdir(join(repo, "src", "extractors"), { recursive: true });
  await writeFile(join(repo, ".gitignore"), ".crew/\n");
  await writeFile(join(repo, "src", "extractors", "alpha.ts"), alphaExtractor);
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "start");
  await git(repo, "update-ref", "refs/origin/main", "main");
}

const record = (dir: string, file: string, value: unknown) => appendFileSync(join(dir, file), `${JSON.stringify(value)}\n`);
export const recorded = <T>(dir: string, file: string): T[] =>
  existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").trimEnd().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : [];

/**
 * A simulated clock: it starts at the real time and moves forward only when `sleep(ms)` is called, by `ms`,
 * without really waiting. Rounds then start on time however slow git is, so none is ever `missed`.
 */
export interface SimulatedClock {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

export function simulatedClock(start = Date.now()): SimulatedClock {
  let at = start;
  return {
    now: () => new Date(at),
    sleep: async (ms) => {
      at += Math.max(0, ms);
    },
  };
}

export interface WorldOptions {
  roundIntervalMs: number;
  rounds: number;
  /** The n-th prices request (1-based, any target) never answers, after `onHang`. */
  hangOnRequest?: number;
  onHang?: () => void;
  staleAfterMs?: number;
  heartbeatMs?: number;
  budgetUsd?: number;
  /** From the n-th prices request on (1-based), alpha answers with a body its extractor cannot read, or refuses us. */
  alphaFrom?: { at: number; kind: "broken" | "refused" };
  /** How many cleared targets have no extractor (beta, then t02..tN). Default 1: beta. */
  targetsToBuild?: number;
  /** How long each Tirion build takes on the simulated clock. Default 0. */
  buildMs?: number;
  /** The n-th Tirion call (1-based) never answers, after `onHang`. */
  hangOnBuild?: number;
  /** Every Tirion build exits 1 (`failure`). */
  failBuilds?: boolean;
  /** The shift's length; default: just long enough for `rounds` rounds. */
  hours?: number;
  /** The code of alpha's extractor on main (default: one that reads the fake prices). */
  alphaExtractor?: string;
  /** How long one extraction may run (default: the Keeper's 60 s). */
  extractTimeoutMs?: number;
  /** The Gatekeeper pass (default: a fake that clears alpha and beta and blocks gamma, writing tonight's decisions). */
  gatekeeper?: (night: { plan: ShiftPlan; targets: readonly Target[]; stateDir: string; log: RunLog }) => Promise<string>;
  /**
   * Whether the checkout's packages count as installed (default true). The test repository has no
   * node_modules (a worktree would link it with a junction); false runs the shift's real check against it.
   */
  packagesReady?: boolean;
  /** Targets with `refresh: daily`. */
  daily?: readonly string[];
  /**
   * The first n `git fetch origin main` calls (counted across a killed process and its restart) fail with an
   * answer, not a dropped connection, so local main cannot fast-forward after a merge.
   */
  fetchFailures?: number;
}

/** One Tirion build as the fake saw it: its target, session, and simulated start time. */
export type BuildRecord = { target: string; session: string; continuing: boolean; at: number };

export async function shiftWorld(dir: string, options: WorldOptions): Promise<RunShiftOptions> {
  await ensureRepo(dir, options.alphaExtractor);
  const repo = repoPath(dir);
  const stateDir = join(dir, "state");
  const log = createRunLog({ dir: join(dir, "runs") });
  const clock = simulatedClock();
  let requests = 0;
  const get: PoliteGet = async (request) => {
    requests++;
    record(dir, "requests.jsonl", request.url);
    if (requests === options.hangOnRequest) {
      options.onHang?.();
      setInterval(() => undefined, 1_000);
      return new Promise(() => undefined);
    }
    const alpha = options.alphaFrom;
    if (alpha !== undefined && requests >= alpha.at && request.url.includes("alpha")) {
      if (alpha.kind === "refused") return { kind: "refused", url: request.url, status: 403, retryAfter: null, reason: "HTTP 403" };
      return { kind: "ok", url: request.url, status: 200, contentType: "application/json", body: '{"renamed":[]}' };
    }
    return { kind: "ok", url: request.url, status: 200, contentType: "application/json", body: JSON.stringify({ items: [{ model: "m1" }, { model: "m2" }] }) };
  };
  const gh = fakeGh(repo);
  const ghExec: typeof gh.exec = async (request) => {
    if (request.command === "gh" && request.args[0] === "pr" && ["create", "merge"].includes(request.args[1] ?? "")) record(dir, "gh.jsonl", request.args.slice(0, 2).join(" "));
    if (request.command === "git" && request.args.join(" ") === "fetch origin main") {
      const failing = recorded<boolean>(dir, "fetches.jsonl").length < (options.fetchFailures ?? 0);
      record(dir, "fetches.jsonl", !failing);
      if (failing) return { code: 128, stdout: "", stderr: "fatal: cannot lock ref 'FETCH_HEAD' (test)" };
    }
    return gh.exec(request);
  };
  const targets = shiftTargets(options.targetsToBuild).map((t): Target => (options.daily?.includes(t.id) ? { ...t, refresh: "daily" } : t));
  let builds = 0;
  // Writes the extractor and test of the target the Builder names in its task ("new extractor for <id>").
  const tirionCounted: TirionBuilds = {
    run: async (call) => {
      builds++;
      const id = call.task.split(" ").at(-1) ?? "";
      record(dir, "tirion.jsonl", call.sessionId);
      record(dir, "builds.jsonl", { target: id, session: call.sessionId, continuing: call.continuing, at: clock.now().getTime() } satisfies BuildRecord);
      if (builds === options.hangOnBuild) {
        options.onHang?.();
        setInterval(() => undefined, 1_000);
        return new Promise(() => undefined);
      }
      await clock.sleep(options.buildMs ?? 0);
      const { tirion } = fakeTirion({ [`src/extractors/${id}.ts`]: `${EXTRACTOR}// ${id}\n`, [`test/extractors/${id}.test.ts`]: "// test\n" }, options.failBuilds === true ? 1 : 0);
      return tirion.run(call);
    },
    dispose: () => undefined,
  };
  return {
    stateDir,
    log,
    now: clock.now,
    newPlan: () => newShiftPlan(clock.now(), options.hours ?? (options.rounds * options.roundIntervalMs - 1) / 3_600_000, options.roundIntervalMs),
    staleAfterMs: options.staleAfterMs ?? 300,
    heartbeatMs: options.heartbeatMs ?? 60_000,
    onStepRun: (key) => record(dir, "steps.jsonl", key),
    logDir: join(dir, "runs"),
    services: async (plan) => {
      const models = await CrewModels.open({ stateFile: join(stateDir, "shift", plan.id, "models.json"), budgetUsd: options.budgetUsd ?? 2, perCallCapUsd: 0.25, ollamaModel: null, log });
      return {
        targets,
        stateDir,
        extractorsDir: join(repo, "src", "extractors"),
        log,
        now: clock.now,
        sleep: clock.sleep,
        ...(options.packagesReady === false ? {} : { setupProblem: () => null }),
        keeper: options.extractTimeoutMs === undefined ? { get } : { get, extractTimeoutMs: options.extractTimeoutMs },
        builder: {
          repoDir: repo,
          exec: ghExec,
          github: { exec: ghExec, repoDir: repo, pollMs: 1, checksTimeoutMs: 1_000, retryWaitMs: 1 },
          tirion: tirionCounted,
          models,
          testCommand: { command: process.execPath, args: ["-e", "require('fs').accessSync('src/extractors')"] },
        },
        gatekeeper: async () => {
          if (options.gatekeeper !== undefined) return options.gatekeeper({ plan, targets, stateDir, log });
          for (const t of targets) {
            const outcome = t.id === "gamma" ? "blocked" : "cleared";
            await writeLastDecision(stateDir, { target_id: t.id, night: plan.night, decided_at: plan.startedAt, outcome, reason: "fake", terms_url: t.terms_url, terms_sha256: "a".repeat(64), verdict: null, effective_verdict: null, quote_verified: null });
          }
          return "succeeded";
        },
        dispose: () => undefined,
      };
    },
  };
}
