/**
 * The night run: an Omega durable workflow that, for each target, checks robots.txt, fetches the
 * terms, and decides (with no model verdict yet). Every step is logged to runs/<date>.jsonl.
 *
 * Durability follows Omega cookbook 39: the runner hands each checkpoint to a file-backed store
 * under state/night/<date>/ before the next step starts. On restart the same night resumes from the
 * saved checkpoint, so finished steps are not run again, and the log records where it resumed.
 * The step that was running when the process died runs again; its side effects are idempotent
 * (terms are fetched once per night, see terms.ts).
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowRunOutput,
  type JsonObject,
} from "@future-agi/omega-core";
import { z } from "zod";
import { FileCheckpointStore, type SavedCheckpoint } from "./checkpoint-store.ts";
import { politeGet, type PoliteGet } from "./fetch/polite.ts";
import { decide, type Decision } from "./gatekeeper/decide.ts";
import { createRobotsChecker } from "./gatekeeper/robots.ts";
import { fetchTerms, readApproval, readTermsText, termsState } from "./gatekeeper/terms.ts";
import { ApprovalRecordSchema, RobotsAnswerSchema, TermsStateSchema } from "./gatekeeper/types.ts";
import { createRunLog, type RunLog } from "./runlog.ts";
import { loadTargets, type Target } from "./targets.ts";
import { localDate } from "./time.ts";

const AGENT = "gatekeeper";

export interface NightOptions {
  targets: readonly Target[];
  stateDir: string;
  approvalsDir: string;
  log: RunLog;
  get: PoliteGet;
  now: () => Date;
}

export type NightResult = {
  night: string;
  status: AgentWorkflowRunOutput["status"] | "already_finished";
  resumed: boolean;
  decisions: Record<string, Pick<Decision, "outcome" | "reason">>;
};

const TermsStepSchema = z.object({ terms: TermsStateSchema, approval: ApprovalRecordSchema.nullable() });
const DecideArgsSchema = z.object({ target_id: z.string(), robots: RobotsAnswerSchema, terms: TermsStepSchema });
/** A tool step's output, as kept in the step record and the checkpoint: the tool result. */
const ToolOutputSchema = z.object({ content: z.unknown() });
const DecisionSummarySchema = z.object({ outcome: z.enum(["blocked", "needs_approval", "paused", "cleared"]), reason: z.string() });

const nodeKey = (targetId: string): string => targetId.replaceAll(/[^a-zA-Z0-9]/g, "_");
export const nodeIds = (targetId: string) => ({
  robots: `robots_${nodeKey(targetId)}`,
  terms: `terms_${nodeKey(targetId)}`,
  decide: `decide_${nodeKey(targetId)}`,
});

const targetIdSchema = {
  type: "object",
  properties: { target_id: { type: "string" } },
  required: ["target_id"],
  additionalProperties: false,
};

function findTarget(targets: readonly Target[], id: unknown): Target {
  const target = targets.find((t) => t.id === id);
  if (target === undefined) throw new Error(`unknown target ${String(id)}`);
  return target;
}

function createTools(options: NightOptions, night: string) {
  const { targets, stateDir, approvalsDir, log } = options;
  const mayFetch = createRobotsChecker(options.get);

  const robots = tool({
    name: "gatekeeper_robots",
    description: "Check robots.txt for one target's URL.",
    inputSchema: targetIdSchema,
    execute: async (input: JsonObject) => {
      const target = findTarget(targets, input.target_id);
      const answer = await mayFetch(target.url, target.min_delay_seconds);
      await log({ agent: AGENT, step: "robots", target: target.id, outcome: answer.allowed ? "allowed" : "disallowed", detail: answer, cost_usd: 0 });
      return answer;
    },
  });

  const terms = tool({
    name: "gatekeeper_terms",
    description: "Fetch one target's terms page once per night and compare its hash with the approved one.",
    inputSchema: targetIdSchema,
    execute: async (input: JsonObject) => {
      const target = findTarget(targets, input.target_id);
      const fetched = await fetchTerms(target, stateDir, night, options.get);
      const approval = await readApproval(approvalsDir, target.id);
      const state = termsState(target.terms_url, fetched, approval.record);
      const detail = { ...state, reused_snapshot: fetched.kind === "ok" && fetched.reused, approval_problem: approval.problem };
      await log({ agent: AGENT, step: "terms", target: target.id, outcome: state.status, detail, cost_usd: 0 });
      return { terms: state, approval: approval.record };
    },
  });

  const decideTool = tool({
    name: "gatekeeper_decide",
    description: "Decide whether one target may be fetched.",
    inputSchema: { type: "object", properties: { target_id: { type: "string" }, robots: { type: "object" }, terms: { type: "object" } }, required: ["target_id", "robots", "terms"] },
    execute: async (input: JsonObject) => {
      const args = DecideArgsSchema.parse(input);
      const { terms: state, approval } = args.terms;
      const termsText = "sha256" in state ? await readTermsText(stateDir, args.target_id, state.sha256) : null;
      const result = decide({ robots: args.robots, terms: state, termsText, approval });
      await log({ agent: AGENT, step: "decide", target: args.target_id, outcome: result.outcome, detail: result, cost_usd: 0 });
      return result;
    },
  });

  return [robots, terms, decideTool];
}

export function nightWorkflow(targets: readonly Target[]): AgentWorkflow {
  const steps = targets.flatMap((target) => {
    const ids = nodeIds(target.id);
    return [
      toolStep(ids.robots, "gatekeeper_robots", { arguments: { target_id: target.id } }),
      toolStep(ids.terms, "gatekeeper_terms", { arguments: { target_id: target.id } }),
      toolStep(ids.decide, "gatekeeper_decide", {
        arguments: { target_id: target.id, robots: `{{nodes.${ids.robots}.content}}`, terms: `{{nodes.${ids.terms}.content}}` },
      }),
    ];
  });
  return defineWorkflow({ id: "tarantula-night", name: "Tarantula night run", steps: [inputStep(), ...steps, outputStep("final")] }).workflow;
}

function createRunner(options: NightOptions, night: string, store: FileCheckpointStore): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const definition of createTools(options, night)) tools.register(definition);
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    // Side effects are made idempotent by the tools themselves, so no tool journal is used.
    journal: false,
    durability: "sync",
    onCheckpoint: (checkpoint, context) => store.save(context.workflowRunId, checkpoint),
  });
}

function decisionsOf(run: AgentWorkflowRunOutput, targets: readonly Target[]): NightResult["decisions"] {
  const decisions: NightResult["decisions"] = {};
  for (const target of targets) {
    const step = run.steps.findLast((s) => s.nodeId === nodeIds(target.id).decide && s.status === "succeeded");
    const fromOutput = ToolOutputSchema.safeParse(step?.output);
    const parsed = DecisionSummarySchema.safeParse(fromOutput.success ? fromOutput.data.content : step?.toolResult?.content);
    if (parsed.success) decisions[target.id] = parsed.data;
  }
  return decisions;
}

async function resumeOrStart(runner: AgentWorkflowRunner, workflow: AgentWorkflow, saved: SavedCheckpoint | null, night: string, log: RunLog) {
  if (saved !== null) {
    const { checkpoint } = saved;
    await log({
      agent: "night",
      step: "resume",
      target: null,
      outcome: checkpoint.phase,
      detail: { from_run: saved.workflowRunId, superstep: checkpoint.superstep, completed: [...checkpoint.completedNodeIds], next: [...checkpoint.nextNodeIds] },
      cost_usd: 0,
    });
    return { resumed: true, run: await runner.resume(workflow, { input: checkpoint.state.input ?? { night } }, { checkpoint, runId: saved.workflowRunId }) };
  }
  await log({ agent: "night", step: "start", target: null, outcome: "started", detail: { night }, cost_usd: 0 });
  return { resumed: false, run: await runner.run(workflow, { input: { night } }) };
}

/** Runs (or resumes) tonight's Gatekeeper pass over every target. */
export async function runNight(options: NightOptions): Promise<NightResult> {
  const night = localDate(options.now());
  const store = new FileCheckpointStore(join(options.stateDir, "night", night));
  const saved = await store.load();
  if (saved?.checkpoint.phase === "finished") {
    await options.log({ agent: "night", step: "skip", target: null, outcome: "already_finished", detail: { night, run: saved.workflowRunId }, cost_usd: 0 });
    return { night, status: "already_finished", resumed: false, decisions: {} };
  }
  const workflow = nightWorkflow(options.targets);
  const { resumed, run } = await resumeOrStart(createRunner(options, night, store), workflow, saved, night, options.log);
  const decisions = decisionsOf(run, options.targets);
  await options.log({ agent: "night", step: "finish", target: null, outcome: run.status, detail: { night, run: run.id, decisions }, cost_usd: 0 });
  return { night, status: run.status, resumed, decisions };
}

async function main(): Promise<void> {
  const result = await runNight({
    targets: await loadTargets(),
    stateDir: "state",
    approvalsDir: "approvals",
    log: createRunLog(),
    get: politeGet,
    now: () => new Date(),
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.status === "failed") process.exitCode = 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
