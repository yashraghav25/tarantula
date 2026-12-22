/**
 * `npm run shift`: the night shift. The Gatekeeper pass, then Keeper rounds every 45 minutes until
 * SHIFT_HOURS (default 7) have passed, sharing the time between rounds with the Builder for each cleared
 * target without an extractor (src/shift/run.ts), then the data PR,
 * as one Omega durable run (src/shift/durable.ts). Model spend is capped at SHIFT_BUDGET_USD (default 2);
 * two DeepSeek provider errors in a row switch the crew's Tirion to OLLAMA_MODEL.
 *
 * Every way the process can end is logged: a finished or failed shift, a crash, or a signal.
 */
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createTirionBuilds } from "./builder/tirion-build.ts";
import { execCommand } from "./crew/exec.ts";
import { CrewModels } from "./crew/models.ts";
import { politeGet } from "./fetch/polite.ts";
import { createVerdictService } from "./gatekeeper/verdict.ts";
import { runNight } from "./night.ts";
import { createRunLog, runLogDir, type RunLog } from "./runlog.ts";
import { runShift, type ShiftServices } from "./shift/durable.ts";
import { newShiftPlan, shiftSettings, type ShiftPlan, type ShiftSettings } from "./shift/plan.ts";
import { stateDir } from "./state-dir.ts";
import { loadTargets, type Target } from "./targets.ts";

// Low enough that one stuck build cannot eat the night's time or budget.
const PER_CALL_CAP_USD = 0.15;
const CHECK_POLL_MS = 60_000;
const CHECKS_TIMEOUT_MS = 15 * 60_000;

function crewSettingsPath(): string {
  return resolve(existsSync("config/tirion-crew.toml") ? "config/tirion-crew.toml" : "config/tirion-crew.example.toml");
}

async function services(plan: ShiftPlan, targets: readonly Target[], state: string, settings: ShiftSettings, log: RunLog): Promise<ShiftServices> {
  const tirionHome = resolve(state, "tirion-home");
  await mkdir(tirionHome, { recursive: true });
  const models = await CrewModels.open({ stateFile: join(state, "shift", plan.id, "models.json"), budgetUsd: settings.budgetUsd, perCallCapUsd: PER_CALL_CAP_USD, ollamaModel: settings.ollamaModel, log });
  const tirion = { command: "tirion", commandPrefix: [], settingsPath: crewSettingsPath(), tirionHome, stateDir: state, log };
  const verdicts = await createVerdictService({ ...tirion, workDir: process.cwd(), retryDelayMs: 30_000, models });
  const builds = await createTirionBuilds(tirion);
  const repoDir = process.cwd();
  return {
    targets,
    stateDir: state,
    extractorsDir: resolve("src", "extractors"),
    log,
    now: () => new Date(),
    sleep: (ms) => sleep(ms),
    keeper: { get: politeGet },
    builder: { repoDir, exec: execCommand, github: { exec: execCommand, repoDir, pollMs: CHECK_POLL_MS, checksTimeoutMs: CHECKS_TIMEOUT_MS }, tirion: builds, models },
    gatekeeper: async () => {
      const night = await runNight({ targets, stateDir: state, approvalsDir: "approvals", log, get: politeGet, verdicts, now: () => new Date(plan.startedAt) });
      return night.status;
    },
    dispose: () => {
      verdicts.dispose();
      builds.dispose();
    },
  };
}

/** Logs how the process ended, then exits; used for crashes and signals. */
function exitLogged(log: RunLog, outcome: string, detail: Record<string, string>, code: number): void {
  log({ agent: "shift", step: "exit", target: null, outcome, detail, cost_usd: 0 })
    .catch(() => undefined)
    .finally(() => process.exit(code));
}

async function main(): Promise<void> {
  const log = createRunLog();
  process.on("uncaughtException", (error) => exitLogged(log, "crashed", { error: error.stack ?? error.message }, 1));
  process.on("unhandledRejection", (reason) => exitLogged(log, "crashed", { error: reason instanceof Error ? (reason.stack ?? reason.message) : String(reason) }, 1));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => exitLogged(log, "stopped", { signal }, 130));
  try {
    const settings = shiftSettings();
    const state = stateDir();
    const targets = await loadTargets();
    const result = await runShift({
      stateDir: state,
      log,
      now: () => new Date(),
      newPlan: () => newShiftPlan(new Date(), settings.hours),
      logDir: runLogDir(),
      services: (plan) => services(plan, targets, state, settings, log),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "failed") process.exitCode = 1;
  } catch (error) {
    await log({ agent: "shift", step: "finish", target: null, outcome: "failed", detail: { error: error instanceof Error ? (error.stack ?? error.message) : String(error) }, cost_usd: 0 });
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
