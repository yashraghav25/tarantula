/**
 * Tirion in build mode as an Omega command-line subagent (cookbook 52), like the verdict but writing
 * code: a SubagentSupervisor with a fixed id and a FileSubagentSessionStore under state/, swept on
 * start-up; a LocalSandbox rooted at the crew branch's worktree that passes on only the crew settings,
 * Tirion's own home and the DeepSeek key (never the developer's sign-in).
 *
 * Each build has a session id the Builder chose and saved before the first launch. A first launch
 * starts that session (`--session-id`); a launch after a restart continues it (`--resume <id>`), and
 * falls back to reopening it by id when the session was never written.
 */
import { join } from "node:path";
import { FileSubagentSessionStore, LocalSandbox, SubagentSupervisor, createShellSubagentProfile } from "@future-agi/omega-core";
import { PASSED_ENV, parseTirionResult, providerAnswered, type TirionResult } from "../gatekeeper/verdict.ts";
import type { RunLog } from "../runlog.ts";

export const BUILDER_SUPERVISOR_ID = "tarantula-builder";
/** One stuck build must not eat the night. */
export const BUILD_TIMEOUT_SECONDS = 900;
/**
 * A build may run any command inside the required shell sandbox: an ask is allowed and recorded rather
 * than ending the run, since a build needs commands Tirion cannot analyse (a short inline script). The
 * sandbox stays offline: no `--allow-network`, a build has no reason to use the network.
 */
export const BUILD_PERMISSION_ARGS = ["--prompt-permission-mode", "allow-and-record", "--shell-sandbox", "required"] as const;

export interface TirionBuildCall {
  worktree: string;
  promptFile: string;
  sessionId: string;
  /** True when this build's session was launched before (the shift restarted mid-build). */
  continuing: boolean;
  routeArgs: readonly string[];
  task: string;
}

export interface TirionBuildResult {
  exitCode: number;
  result: TirionResult | null;
  sessionArgs: string[];
}

export interface TirionBuilds {
  run(call: TirionBuildCall): Promise<TirionBuildResult>;
  dispose(): void;
}

export interface TirionBuildConfig {
  command: string;
  commandPrefix: readonly string[];
  settingsPath: string;
  tirionHome: string;
  stateDir: string;
  log: RunLog;
}

export function sessionArgs(sessionId: string, continuing: boolean, reopen = false): string[] {
  if (reopen) return ["--session-id", sessionId, "--resume-existing"];
  return continuing ? ["--resume", sessionId] : ["--session-id", sessionId];
}

class SupervisedBuilds implements TirionBuilds {
  private readonly config: TirionBuildConfig;
  private readonly supervisor: SubagentSupervisor;

  constructor(config: TirionBuildConfig, supervisor: SubagentSupervisor) {
    this.config = config;
    this.supervisor = supervisor;
  }

  dispose(): void {
    this.supervisor.dispose();
  }

  async run(call: TirionBuildCall): Promise<TirionBuildResult> {
    const first = await this.launch(call, sessionArgs(call.sessionId, call.continuing));
    const neverOpened = call.continuing && first.exitCode !== 0 && !providerAnswered(first.exitCode, first.result);
    return neverOpened ? this.launch(call, sessionArgs(call.sessionId, true, true)) : first;
  }

  private async launch(call: TirionBuildCall, session: string[]): Promise<TirionBuildResult> {
    const { config } = this;
    const timeoutMs = (BUILD_TIMEOUT_SECONDS + 60) * 1000;
    const profile = createShellSubagentProfile({
      id: "tirion-extractor-build",
      name: "Tirion extractor build",
      runtime: "code-agent",
      command: config.command,
      cwd: call.worktree,
      args: [
        ...config.commandPrefix,
        "--prompt", `@${call.promptFile}`,
        "--mode", "build",
        "--format", "result-json",
        ...BUILD_PERMISSION_ARGS,
        "--timeout", String(BUILD_TIMEOUT_SECONDS),
        ...session,
        ...call.routeArgs,
      ],
      env: { TIRION_SETTINGS_PATH: config.settingsPath, TIRION_HOME: config.tirionHome },
      timeoutMs,
    });
    const sandbox = new LocalSandbox({ mode: "local", root: call.worktree, inheritEnv: false, secretEnv: PASSED_ENV, timeoutMs });
    const started = await this.supervisor.start({ task: call.task, profile, sandbox, stdin: "", parent: { agentId: "builder" } });
    const finished = await this.supervisor.wait(started.id);
    return { exitCode: finished.result?.exitCode ?? -1, result: parseTirionResult(finished.result?.stdout ?? ""), sessionArgs: session };
  }
}

/** Opens the build supervisor and marks sessions a dead crew process left running. */
export async function createTirionBuilds(config: TirionBuildConfig): Promise<TirionBuilds> {
  const store = new FileSubagentSessionStore(join(config.stateDir, "subagents", "builder-sessions.json"));
  const supervisor = new SubagentSupervisor({ store, supervisorId: BUILDER_SUPERVISOR_ID, maxConcurrent: 1 });
  const swept = await supervisor.sweepStaleSessions("the crew process that started this build stopped");
  if (swept.length > 0) {
    const detail = { sessions: swept.map((s) => ({ id: s.id, status: s.status })) };
    await config.log({ agent: "builder", step: "sweep_subagents", target: null, outcome: "swept", detail, cost_usd: 0 });
  }
  return new SupervisedBuilds(config, supervisor);
}
