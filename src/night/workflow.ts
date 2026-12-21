/**
 * The night's Gatekeeper graph: for each target, robots.txt, then the terms, then the decision.
 * Each step is an Omega tool node, so the tool journal records it (see durable.ts).
 */
import {
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowRunOutput,
  type JsonObject,
  type ToolDefinition,
} from "@future-agi/omega-core";
import { z } from "zod";
import type { PoliteGet } from "../fetch/polite.ts";
import { decide } from "../gatekeeper/decide.ts";
import { createRobotsChecker } from "../gatekeeper/robots.ts";
import { fetchTerms, readApproval, readTermsText, termsState } from "../gatekeeper/terms.ts";
import { ApprovalRecordSchema, RobotsAnswerSchema, TermsStateSchema } from "../gatekeeper/types.ts";
import type { RunLog } from "../runlog.ts";
import type { Target } from "../targets.ts";

const AGENT = "gatekeeper";

export interface GatekeeperDeps {
  targets: readonly Target[];
  stateDir: string;
  approvalsDir: string;
  log: RunLog;
  get: PoliteGet;
  night: string;
}

export const DecisionSummarySchema = z.object({
  outcome: z.enum(["blocked", "needs_approval", "paused", "cleared"]),
  reason: z.string(),
});
export type DecisionSummary = z.infer<typeof DecisionSummarySchema>;

const TermsStepSchema = z.object({ terms: TermsStateSchema, approval: ApprovalRecordSchema.nullable() });
const DecideArgsSchema = z.object({ target_id: z.string(), robots: RobotsAnswerSchema, terms: TermsStepSchema });
/** A tool node's output, as kept in the step record and the checkpoint: the tool result. */
const ToolOutputSchema = z.object({ content: z.unknown() });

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

function robotsTool({ targets, log, get }: GatekeeperDeps): ToolDefinition {
  const mayFetch = createRobotsChecker(get);
  return tool({
    name: "gatekeeper_robots",
    description: "Check robots.txt for one target's URL.",
    inputSchema: targetIdSchema,
    annotations: { readOnly: true, idempotent: true },
    execute: async (input: JsonObject) => {
      const target = findTarget(targets, input.target_id);
      const answer = await mayFetch(target.url, target.min_delay_seconds);
      await log({ agent: AGENT, step: "robots", target: target.id, outcome: answer.allowed ? "allowed" : "disallowed", detail: answer, cost_usd: 0 });
      return answer;
    },
  });
}

function termsTool({ targets, stateDir, approvalsDir, log, get, night }: GatekeeperDeps): ToolDefinition {
  return tool({
    name: "gatekeeper_terms",
    description: "Fetch one target's terms page once per night and compare its hash with the approved one.",
    inputSchema: targetIdSchema,
    // Safe to repeat: the terms are fetched at most once per target and night (terms.ts).
    annotations: { idempotent: true },
    execute: async (input: JsonObject) => {
      const target = findTarget(targets, input.target_id);
      const fetched = await fetchTerms(target, stateDir, night, get);
      const approval = await readApproval(approvalsDir, target.id);
      const state = termsState(target.terms_url, fetched, approval.record);
      const detail = { ...state, reused_snapshot: fetched.kind === "ok" && fetched.reused, approval_problem: approval.problem };
      await log({ agent: AGENT, step: "terms", target: target.id, outcome: state.status, detail, cost_usd: 0 });
      return { terms: state, approval: approval.record };
    },
  });
}

function decideTool({ stateDir, log }: GatekeeperDeps): ToolDefinition {
  return tool({
    name: "gatekeeper_decide",
    description: "Decide whether one target may be fetched.",
    inputSchema: {
      type: "object",
      properties: { target_id: { type: "string" }, robots: { type: "object" }, terms: { type: "object" } },
      required: ["target_id", "robots", "terms"],
    },
    annotations: { idempotent: true },
    execute: async (input: JsonObject) => {
      const args = DecideArgsSchema.parse(input);
      const { terms: state, approval } = args.terms;
      const termsText = "sha256" in state ? await readTermsText(stateDir, args.target_id, state.sha256) : null;
      const result = decide({ robots: args.robots, terms: state, termsText, approval });
      await log({ agent: AGENT, step: "decide", target: args.target_id, outcome: result.outcome, detail: result, cost_usd: 0 });
      return result;
    },
  });
}

export function createGatekeeperTools(deps: GatekeeperDeps): ToolDefinition[] {
  return [robotsTool(deps), termsTool(deps), decideTool(deps)];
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

export function decisionsOf(run: AgentWorkflowRunOutput, targets: readonly Target[]): Record<string, DecisionSummary> {
  const decisions: Record<string, DecisionSummary> = {};
  for (const target of targets) {
    const step = run.steps.findLast((s) => s.nodeId === nodeIds(target.id).decide && s.status === "succeeded");
    const fromOutput = ToolOutputSchema.safeParse(step?.output);
    const parsed = DecisionSummarySchema.safeParse(fromOutput.success ? fromOutput.data.content : step?.toolResult?.content);
    if (parsed.success) decisions[target.id] = parsed.data;
  }
  return decisions;
}
