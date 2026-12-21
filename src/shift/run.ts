/**
 * One shift, start to end: the Gatekeeper pass, the Builder for every cleared target without an
 * extractor, Keeper rounds every 45 minutes until the end time, then the data PR. Every side effect is a
 * journaled step, so running driveShift again after a kill replays what was done (instantly, without
 * repeating a fetch, a Tirion call, a PR or a merge) and carries on from where it stopped.
 *
 * Nothing here throws for a target's or a round's failure: each ends in a logged outcome and the shift
 * goes on. The outcomes that need a person tomorrow are logged as `for_morning_report`.
 */
import { buildExtractor, type BuilderDeps } from "../builder/builder.ts";
import type { ShipOutcome } from "../builder/ship.ts";
import { readLastDecision } from "../gatekeeper/decisions.ts";
import { loadExtractor } from "../keeper/keeper.ts";
import type { RunLog } from "../runlog.ts";
import type { Target } from "../targets.ts";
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
}

export type ShiftSummary = {
  shift: string;
  cleared: string[];
  rounds: number;
  builds: Record<string, string>;
  morning_report: string[];
  data: string;
};

type TargetState = { stopped: boolean; repaired: boolean };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class Shift {
  private readonly deps: ShiftDeps;
  private readonly keeperDeps: KeeperDeps;
  private readonly states = new Map<string, TargetState>();
  private readonly summary: ShiftSummary;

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
    const fresh = { stopped: false, repaired: false };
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
    this.summary.cleared = await this.gatekeeper();
    this.deps.onPhase?.("builder");
    for (const target of this.cleared()) await this.buildIfMissing(target);
    await this.rounds();
    this.deps.onPhase?.("data");
    await this.data();
    return this.summary;
  }

  private cleared(): Target[] {
    return this.deps.targets.filter((t) => this.summary.cleared.includes(t.id));
  }

  private async gatekeeper(): Promise<string[]> {
    try {
      return await this.deps.steps<string[]>("gatekeeper", async () => {
        const status = await this.deps.gatekeeper();
        const decisions = await Promise.all(this.deps.targets.map(async (t) => [t.id, (await readLastDecision(this.deps.stateDir, t.id))?.outcome ?? "none"] as const));
        const cleared = decisions.filter(([, outcome]) => outcome === "cleared").map(([id]) => id);
        await this.log("gatekeeper", null, status, { decisions: Object.fromEntries(decisions), cleared });
        return cleared;
      });
    } catch (error) {
      await this.log("gatekeeper", null, "failed", { error: message(error) });
      return [];
    }
  }

  private async buildIfMissing(target: Target): Promise<void> {
    try {
      // Decided once and journaled: after a restart the replay takes the same path even though the merge has
      // since put the extractor on main.
      const needed = await this.deps.steps<boolean>(`build-needed:${target.id}`, async () => (await loadExtractor(this.deps.extractorsDir, target.id)) === null);
      if (!needed) return;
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
    return { ...this.deps.builder, steps: this.deps.steps, log: this.deps.log, now: this.deps.now, stateDir: this.deps.stateDir };
  }

  private async afterBuild(target: Target, kind: string, outcome: ShipOutcome): Promise<void> {
    this.summary.builds[`${target.id}:${kind}`] = outcome.status;
    if (outcome.status !== "merged") await this.forMorning(`build:${target.id}:${kind}`, target.id, `${kind} extractor ${outcome.status}: ${outcome.reason}`);
  }

  private async rounds(): Promise<void> {
    const { plan } = this.deps;
    for (let n = 0; ; n++) {
      const due = roundDueAt(plan, n);
      if (due === null) return;
      const round = roundId(plan, n);
      const missed = await this.deps.steps<boolean>(`round:${round}:start`, async () => {
        const late = this.deps.now().getTime() >= due + plan.roundIntervalMs;
        if (late) await this.log("round", null, "missed", { round, due_at: new Date(due).toISOString() });
        return late;
      });
      if (missed) continue;
      const wait = due - this.deps.now().getTime();
      if (wait > 0) {
        this.deps.onPhase?.(`waiting for ${round}`);
        await this.deps.sleep(wait);
      }
      this.deps.onPhase?.(`keeper ${round}`);
      await this.round(round);
      this.summary.rounds = n + 1;
    }
  }

  private async round(round: string): Promise<void> {
    const results: Record<string, string> = {};
    for (const target of this.cleared()) {
      if (this.state(target.id).stopped) continue;
      results[target.id] = await this.keep(target, round);
    }
    await this.deps.steps<boolean>(`round:${round}:done`, async () => {
      const kinds = Object.values(results);
      let outcome = "done";
      if (kinds.length === 0) outcome = "idle";
      else if (kinds.every((k) => k === "quiet")) outcome = "quiet";
      await this.log("round", null, outcome, { round, targets: results });
      return true;
    });
  }

  private async keep(target: Target, round: string): Promise<string> {
    let result: RoundResult;
    try {
      // A target whose build did not land has nothing to run: do not fetch it.
      if ((await loadExtractor(this.deps.extractorsDir, target.id)) === null) return "no_extractor";
      result = await keeperRound(this.keeperDeps, target, round);
    } catch (error) {
      await this.forMorning(`keeper-error:${round}:${target.id}`, target.id, `the Keeper round ${round} stopped: ${message(error)}`);
      return "error";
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
