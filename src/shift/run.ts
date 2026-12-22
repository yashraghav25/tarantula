/**
 * One shift, start to end: the Gatekeeper pass, then one loop that shares the night between Keeper rounds
 * (every 45 minutes until the end time) and the Builder (one cleared target without an extractor at a
 * time, in targets.yaml order), then the data PR. Each pass of the loop chooses one thing: the round that
 * is due, else the next build, else a wait until the next round. A build is never interrupted: a round
 * that comes due meanwhile runs as soon as it ends. No build, first try or repair, starts in the last 40
 * minutes.
 *
 * Every choice and every side effect is a journaled step, so running driveShift again after a kill replays
 * the same choices in the same order (instantly, without repeating a fetch, a Tirion call, a PR or a
 * merge) and carries on from where it stopped.
 *
 * Nothing here throws for a target's or a round's failure: each ends in a logged outcome and the shift
 * goes on. The outcomes that need a person tomorrow are logged as `for_morning_report`.
 */
import { buildExtractor, type BuilderDeps } from "../builder/builder.ts";
import type { ShipOutcome } from "../builder/ship.ts";
import { readLastDecision } from "../gatekeeper/decisions.ts";
import { checkoutSetupProblem } from "../builder/setup.ts";
import { fastForwardMain } from "../builder/worktree.ts";
import { hasExtractorFile } from "../keeper/extract-run.ts";
import type { RunLog } from "../runlog.ts";
import { refreshOf, type Target } from "../targets.ts";
import { publishData } from "./data.ts";
import { fetchStep, keeperRound, savedPages, type KeeperDeps, type RoundResult } from "./keeper-round.ts";
import { roundDueAt, roundId, type ShiftPlan } from "./plan.ts";
import type { StepRunner } from "./steps.ts";

export interface ShiftDeps {
  plan: ShiftPlan;
  targets: readonly Target[];
  stateDir: string;
  extractorsDir: string;
  steps: StepRunner;
  log: RunLog;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  keeper: Omit<KeeperDeps, "steps" | "shiftId" | "stateDir" | "extractorsDir" | "log" | "now">;
  builder: Omit<BuilderDeps, "steps" | "log" | "now" | "stateDir">;
  /** The Gatekeeper pass for the shift's night (runNight); its decisions are read back from state. */
  gatekeeper: () => Promise<string>;
  /** Told what the shift is doing, for the heartbeat. */
  onPhase?: (phase: string) => void;
  /** What is wrong with the checkout's setup for a build, or null; by default its node_modules must hold zod and vitest. */
  setupProblem?: () => string | null;
}

export type ShiftSummary = {
  shift: string;
  cleared: string[];
  rounds: number;
  builds: Record<string, string>;
  morning_report: string[];
  data: string;
};

/** `collected`: a round succeeded for the target this shift (a `daily` target is then not kept again). */
type TargetState = { stopped: boolean; repaired: boolean; collected: boolean };

/** Round results that count as quiet in the round's log line. */
const QUIET = new Set(["quiet", "daily_done"]);

/** No build, first try or repair, starts this close to the end of the shift. */
export const NO_NEW_BUILD_MS = 40 * 60_000;

/**
 * One pass of the shift's loop, journaled before it is acted on. `round` is the index of the next round to
 * run, after skipping the rounds that were missed; `unreached` lists the targets never built this shift.
 */
type Choice =
  | { kind: "round"; round: number }
  | { kind: "build"; round: number; target: string }
  | { kind: "wait"; round: number; until: number; setup?: string }
  | { kind: "end"; round: number; unreached: string[]; setup?: string };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class Shift {
  private readonly deps: ShiftDeps;
  private readonly keeperDeps: KeeperDeps;
  private readonly states = new Map<string, TargetState>();
  private readonly summary: ShiftSummary;
  /** Targets the Builder already chose this shift, whatever came of it. */
  private readonly tried = new Set<string>();
  private nextRound = 0;
  /** A build ended with `budget_reached`: no more builds this shift, first try or repair. */
  private budgetSpent = false;
  /** The shift's one report line about its own setup was given. */
  private setupReported = false;
  /** A merge landed but local main could not fast-forward: the merged extractor is not on disk yet. */
  private mainBehind = false;

  constructor(deps: ShiftDeps) {
    this.deps = deps;
    this.keeperDeps = { ...deps.keeper, steps: deps.steps, shiftId: deps.plan.id, stateDir: deps.stateDir, extractorsDir: deps.extractorsDir, log: deps.log, now: deps.now };
    this.summary = { shift: deps.plan.id, cleared: [], rounds: 0, builds: {}, morning_report: [], data: "not committed" };
  }

  private log(step: string, target: string | null, outcome: string, detail: Parameters<RunLog>[0]["detail"]) {
    return this.deps.log({ agent: "shift", step, target, outcome, detail, cost_usd: 0 });
  }

  private state(id: string): TargetState {
    const existing = this.states.get(id);
    if (existing !== undefined) return existing;
    const fresh = { stopped: false, repaired: false, collected: false };
    this.states.set(id, fresh);
    return fresh;
  }

  /** Logged once (inside a journaled step), and kept for the summary on every replay. */
  private async forMorning(key: string, target: string, why: string): Promise<void> {
    this.summary.morning_report.push(`${target}: ${why}`);
    await this.deps.steps<boolean>(`report:${key}`, async () => {
      await this.log("report", target, "for_morning_report", { why });
      return true;
    });
  }

  async run(): Promise<ShiftSummary> {
    this.deps.onPhase?.("gatekeeper");
    const gate = await this.gatekeeper();
    this.summary.cleared = gate.cleared;
    if (gate.undecided.length > 0) {
      const why = `the Gatekeeper pass failed twice, so these targets have no decision tonight and are not collected: ${gate.undecided.join(", ")}`;
      await this.forMorning("gatekeeper-undecided", "gatekeeper", why);
    }
    await this.night();
    this.deps.onPhase?.("data");
    await this.data();
    return this.summary;
  }

  private cleared(): Target[] {
    return this.deps.targets.filter((t) => this.summary.cleared.includes(t.id));
  }

  /** One Gatekeeper pass; a pass that throws counts as failed. */
  private async gatePass(): Promise<string> {
    try {
      return await this.deps.gatekeeper();
    } catch (error) {
      await this.log("gatekeeper", null, "pass_failed", { error: message(error) });
      return "failed";
    }
  }

  /**
   * The night's Gatekeeper pass. A failed pass is run once more: runNight resumes it from its newest
   * checkpoint, so nothing decided already is fetched or asked again. Only decisions of tonight count
   * (readLastDecision returns the last one of any night). After a second failure the shift goes on with the
   * targets cleared so far; `undecided` names the targets with no decision tonight.
   */
  private async gatekeeper(): Promise<{ cleared: string[]; undecided: string[] }> {
    try {
      return await this.deps.steps<{ cleared: string[]; undecided: string[] }>("gatekeeper", async () => {
        let status = await this.gatePass();
        if (status === "failed") {
          await this.log("gatekeeper", null, "retry", { first: status });
          status = await this.gatePass();
        }
        const tonight = async (id: string) => {
          const decision = await readLastDecision(this.deps.stateDir, id);
          return decision !== null && decision.night === this.deps.plan.night ? decision.outcome : "none";
        };
        const decisions = await Promise.all(this.deps.targets.map(async (t) => [t.id, await tonight(t.id)] as const));
        const cleared = decisions.filter(([, outcome]) => outcome === "cleared").map(([id]) => id);
        const undecided = status === "failed" ? decisions.filter(([, outcome]) => outcome === "none").map(([id]) => id) : [];
        await this.log("gatekeeper", null, status, { decisions: Object.fromEntries(decisions), cleared });
        return { cleared, undecided };
      });
    } catch (error) {
      await this.log("gatekeeper", null, "failed", { error: message(error) });
      return { cleared: [], undecided: [] };
    }
  }

  /** The shift's loop: rounds and builds share the night until no round is left. */
  private async night(): Promise<void> {
    const { plan } = this.deps;
    for (let pass = 0; ; pass++) {
      const choice = await this.choose(pass);
      this.nextRound = choice.round;
      if (this.mainBehind && (choice.kind === "round" || choice.kind === "build")) await this.syncMain(pass);
      if (choice.kind === "round") {
        const round = roundId(plan, choice.round);
        this.deps.onPhase?.(`keeper ${round}`);
        await this.round(round);
        this.nextRound = choice.round + 1;
        this.summary.rounds = choice.round + 1;
      } else if (choice.kind === "build") {
        this.tried.add(choice.target);
        const target = this.deps.targets.find((t) => t.id === choice.target);
        this.deps.onPhase?.(`builder ${choice.target}`);
        if (target !== undefined) await this.buildNew(target);
      } else if (choice.kind === "wait") {
        if (choice.setup !== undefined) await this.reportSetup(`builds skipped: ${choice.setup}`);
        this.deps.onPhase?.(`waiting for ${roundId(plan, choice.round)}`);
        const wait = choice.until - this.deps.now().getTime();
        if (wait > 0) await this.deps.sleep(wait);
      } else {
        if (choice.setup !== undefined) await this.reportSetup(`builds skipped: ${choice.setup}`);
        const why = choice.setup === undefined ? "no extractor: the shift had no time left to build one (no build starts in the last 40 minutes)" : "no extractor: builds were skipped because of the crew's setup";
        for (const id of choice.unreached) await this.forMorning(`not-reached:${id}`, id, why);
        if (this.mainBehind) {
          await this.forMorning("main-behind", "main", "local main never caught up with GitHub after a merge, so extractors merged tonight were not collected; run git pull");
        }
        return;
      }
    }
  }

  /**
   * Tries again to bring local main up to GitHub's after a merge whose fast-forward failed, so the merged extractor
   * is on disk for the next build and round. Journaled per pass: a replay takes the same path. Never throws.
   */
  private async syncMain(pass: number): Promise<void> {
    const { builder } = this.deps;
    const synced = await this.deps.steps<{ ok: boolean; detail: string }>(`main:${pass}`, async () => {
      let result: { ok: boolean; detail: string };
      try {
        result = await fastForwardMain({ exec: builder.exec, repoDir: builder.repoDir, retryWaitMs: builder.github.retryWaitMs });
      } catch (error) {
        result = { ok: false, detail: message(error) };
      }
      await this.log("main", null, result.ok ? "updated" : "behind", { pass, detail: result.detail });
      return result;
    });
    if (synced.ok) this.mainBehind = false;
  }

  /** What is wrong with the checkout's setup for a build, or null. */
  private setupProblem(): string | null {
    return this.deps.setupProblem === undefined ? checkoutSetupProblem(this.deps.builder.repoDir) : this.deps.setupProblem();
  }

  /**
   * The shift's one report line about its own setup (a package missing from node_modules), however often it
   * shows: a missing package for an extractor, or builds skipped. Logged once inside a journaled step.
   */
  private async reportSetup(why: string): Promise<void> {
    if (this.setupReported) return;
    this.setupReported = true;
    await this.forMorning("setup", "setup", why);
  }

  /** Whether a build, first try or repair, may start at `now`. */
  private mayStartBuild(now: number): boolean {
    return now < Date.parse(this.deps.plan.endsAt) - NO_NEW_BUILD_MS;
  }

  /** Cleared targets without an extractor that the Builder has not tried this shift, in targets.yaml order. */
  private async unbuilt(): Promise<Target[]> {
    const missing: Target[] = [];
    for (const target of this.cleared()) {
      // Only whether the file exists: importing it here could throw into the journaled choice.
      if (!this.tried.has(target.id) && !hasExtractorFile(this.deps.extractorsDir, target.id)) missing.push(target);
    }
    return missing;
  }

  /**
   * Chooses what the shift does next, and journals the choice before it is acted on: a replay after a kill
   * takes the same path even though time has moved on and a merge may have put an extractor on main.
   */
  private choose(pass: number): Promise<Choice> {
    return this.deps.steps<Choice>(`choice:${pass}`, async () => {
      const { plan } = this.deps;
      const now = this.deps.now().getTime();
      let n = this.nextRound;
      for (let due = roundDueAt(plan, n); due !== null && now >= due + plan.roundIntervalMs; due = roundDueAt(plan, ++n)) {
        await this.log("round", null, "missed", { round: roundId(plan, n), due_at: new Date(due).toISOString() });
      }
      const due = roundDueAt(plan, n);
      if (due !== null && now >= due) return { kind: "round", round: n };
      // Once the budget is spent, the targets still to build were reported then: none is chosen or reported again.
      const unbuilt = this.budgetSpent ? [] : await this.unbuilt();
      const next = unbuilt[0];
      // A build whose tests cannot run is not paid for: with the setup broken, this pass builds nothing.
      const problem = next !== undefined && this.mayStartBuild(now) ? this.setupProblem() : null;
      if (problem !== null) await this.log("setup", null, "builds_skipped", { problem, next: next?.id ?? null });
      if (next !== undefined && this.mayStartBuild(now) && problem === null) return { kind: "build", round: n, target: next.id };
      const setup = problem === null ? {} : { setup: problem };
      if (due !== null) return { kind: "wait", round: n, until: due, ...setup };
      return { kind: "end", round: n, unreached: unbuilt.map((t) => t.id), ...setup };
    });
  }

  private async buildNew(target: Target): Promise<void> {
    try {
      const fixture = await fetchStep(this.keeperDeps, target, "fixture");
      if (fixture.kind !== "ok") {
        await this.forMorning(`fixture:${target.id}`, target.id, `could not fetch a fixture for a new extractor: ${fixture.reason}`);
        return;
      }
      const pages = await savedPages(this.keeperDeps, target, "fixture");
      const outcome = await buildExtractor(this.builderDeps(), { target, kind: "new", pages, evidence: null });
      await this.afterBuild(target, "new", outcome);
    } catch (error) {
      await this.forMorning(`build-error:${target.id}`, target.id, `the new extractor build stopped: ${message(error)}`);
    }
  }

  private builderDeps(): BuilderDeps {
    const fixDeadline = Date.parse(this.deps.plan.endsAt) - NO_NEW_BUILD_MS;
    return { get: this.deps.keeper.get, fixDeadline, ...this.deps.builder, steps: this.deps.steps, log: this.deps.log, now: this.deps.now, stateDir: this.deps.stateDir };
  }

  private async afterBuild(target: Target, kind: string, outcome: ShipOutcome): Promise<void> {
    this.summary.builds[`${target.id}:${kind}`] = outcome.status;
    if (outcome.status === "merged" && outcome.main_updated === false) this.mainBehind = true;
    if (outcome.status !== "merged") await this.forMorning(`build:${target.id}:${kind}`, target.id, `${kind} extractor ${outcome.status}: ${outcome.reason}`);
    if (outcome.status === "budget_reached" && !this.budgetSpent) await this.stopBuilding();
  }

  /**
   * The budget is spent: no more builds this shift. The targets still waiting for one are listed once, in one
   * line, inside a journaled step, so a replay after a kill reports the same targets and takes the same path.
   */
  private async stopBuilding(): Promise<void> {
    this.budgetSpent = true;
    const unbuilt = await this.deps.steps<string[]>("budget-spent", async () => (await this.unbuilt()).map((t) => t.id));
    if (unbuilt.length === 0) return;
    const why = `the shift's model budget is spent, so no more extractors are built this shift (first try or repair); not built: ${unbuilt.join(", ")}`;
    await this.forMorning("budget-spent", "builder", why);
  }

  private async round(round: string): Promise<void> {
    const results: Record<string, string> = {};
    for (const target of this.cleared()) {
      const state = this.state(target.id);
      if (state.stopped) continue;
      // Data that changes once a day is collected once a shift: fetching it every round is pointless and impolite.
      if (refreshOf(target) === "daily" && state.collected) {
        results[target.id] = "daily_done";
        continue;
      }
      const result = await this.keep(target, round);
      if (result === "changed" || result === "quiet") state.collected = true;
      results[target.id] = result;
    }
    await this.deps.steps<boolean>(`round:${round}:done`, async () => {
      const kinds = Object.values(results);
      let outcome = "done";
      if (kinds.length === 0) outcome = "idle";
      else if (kinds.every((k) => QUIET.has(k))) outcome = "quiet";
      await this.log("round", null, outcome, { round, targets: results });
      return true;
    });
  }

  private async keep(target: Target, round: string): Promise<string> {
    let result: RoundResult;
    try {
      // A target whose build did not land (or has not run yet) has nothing to run: do not fetch it. Journaled:
      // a replay of an early round must not fetch a target whose extractor a later build merged.
      const hasExtractor = await this.deps.steps<boolean>(`round:${round}:${target.id}:extractor`, async () => hasExtractorFile(this.deps.extractorsDir, target.id));
      if (!hasExtractor) return "no_extractor";
      result = await keeperRound(this.keeperDeps, target, round);
    } catch (error) {
      await this.forMorning(`keeper-error:${round}:${target.id}`, target.id, `the Keeper round ${round} stopped: ${message(error)}`);
      return "error";
    }
    if (result.kind === "setup_error") {
      // The crew's own setup, not the extractor: no repair, and the next round tries the target again.
      await this.reportSetup(`extractors could not run because of the crew's setup, not a broken extractor (first seen for ${target.id}): ${result.message}; no repair was started`);
    }
    if (result.kind === "breakage") await this.onBreakage(target, round, result);
    return result.kind;
  }

  private async onBreakage(target: Target, round: string, result: Extract<RoundResult, { kind: "breakage" }>): Promise<void> {
    const state = this.state(target.id);
    if (result.breakage.kind === "refused") {
      // Never retried around: polite.ts refuses the domain for the rest of the process, and so does the Keeper.
      state.stopped = true;
      await this.forMorning(`refused:${target.id}`, target.id, `refused us (${result.breakage.message}); not fetched again this shift`);
      return;
    }
    if (state.repaired) {
      state.stopped = true;
      await this.forMorning(`second-breakage:${target.id}`, target.id, `broke again after tonight's repair attempt (${result.breakage.kind}: ${result.breakage.message}); not kept again this shift`);
      return;
    }
    if (this.budgetSpent) {
      state.stopped = true;
      const why = `broke (${result.breakage.kind}: ${result.breakage.message}); no repair: the shift's model budget is spent; not kept again this shift`;
      await this.forMorning(`repair-budget:${target.id}`, target.id, why);
      return;
    }
    // Decided once and journaled, like every choice of the loop.
    const late = await this.deps.steps<boolean>(`repair-late:${target.id}`, async () => !this.mayStartBuild(this.deps.now().getTime()));
    if (late) {
      state.stopped = true;
      const why = `broke in the last 40 minutes (${result.breakage.kind}: ${result.breakage.message}); no repair started, not kept again this shift`;
      await this.forMorning(`repair-late:${target.id}`, target.id, why);
      return;
    }
    // A repair whose tests cannot run is not paid for either. Decided once and journaled.
    const setup = await this.deps.steps<string | null>(`repair-setup:${round}:${target.id}`, async () => {
      const problem = this.setupProblem();
      if (problem !== null) await this.log("setup", target.id, "repair_skipped", { problem, round });
      return problem;
    });
    if (setup !== null) {
      await this.reportSetup(`builds skipped: ${setup}`);
      return;
    }
    state.repaired = true;
    try {
      const pages = await savedPages(this.keeperDeps, target, round);
      const outcome = await buildExtractor(this.builderDeps(), { target, kind: "repair", pages, evidence: result.breakage });
      await this.afterBuild(target, "repair", outcome);
    } catch (error) {
      await this.forMorning(`repair-error:${target.id}`, target.id, `the repair stopped: ${message(error)}`);
    }
  }

  private async data(): Promise<void> {
    try {
      const outcome = await publishData({ ...this.deps.builder, steps: this.deps.steps, log: this.deps.log, stateDir: this.deps.stateDir }, this.deps.plan, this.deps.targets);
      this.summary.data = `${outcome.status}: ${outcome.reason}`;
      if (outcome.status === "needs_human") await this.forMorning("data", "data", `the data PR needs a person: ${outcome.reason}`);
    } catch (error) {
      this.summary.data = `failed: ${message(error)}`;
      await this.forMorning("data-error", "data", `the data commit stopped: ${message(error)}`);
    }
  }
}

export function driveShift(deps: ShiftDeps): Promise<ShiftSummary> {
  return new Shift(deps).run();
}
