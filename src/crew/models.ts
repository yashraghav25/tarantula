/**
 * The crew's model calls for one shift (Tirion's verdicts and builds), behind two guards:
 *
 * - Spend: one Omega spend budget ledger (`createSpendBudgetLedger`, block mode) at SHIFT_BUDGET_USD
 *   for the whole shift. Tirion is an external process, so each call is one physical attempt on a
 *   priced stand-in route where a token is a millionth of a dollar: reserve the per-call cap before
 *   the call, settle Tirion's reported cost after it. A refused reservation means the cap is reached:
 *   no model is called again this shift. The ledger's spend is saved after every settlement and read
 *   back on restart.
 * - Provider: two provider errors in a row from DeepSeek switch the crew's Tirion to a local Ollama
 *   model (OLLAMA_MODEL) for the rest of the shift. The switch is saved and logged.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  OmegaSpendBudgetExceededError,
  createSpendBudgetLedger,
  type ModelProvider,
  type ModelRequest,
  type OmegaSpendBudgetLedger,
} from "@future-agi/omega-core";
import { z } from "zod";
import type { RunLog } from "../runlog.ts";

/** The stand-in route the ledger prices: one token is one millionth of a US dollar. */
const USD_ROUTE = "tirion-crew-usd";
const MICRO = 1_000_000;

export type RouteName = "deepseek" | "ollama";

export interface Route {
  name: RouteName;
  /** Extra Tirion arguments for this route; none for the crew settings' default (DeepSeek). */
  args: string[];
}

/** What one model call reports back to the guard. */
export interface CallOutcome {
  /** Tirion's reported cost in USD; 0 when the provider never answered. */
  cost: number;
  /** Whether the provider answered at least once. */
  answered: boolean;
  /** Whether the call failed because the provider dropped or refused (not our prompt or our checks). */
  providerError: boolean;
}

export type Guarded<T> = { kind: "ran"; value: T; route: RouteName } | { kind: "budget_reached"; spentUsd: number; budgetUsd: number };

const StateSchema = z.object({ spentUsd: z.number().nonnegative(), route: z.enum(["deepseek", "ollama"]), providerErrorsInARow: z.number().int().nonnegative() });
type State = z.infer<typeof StateSchema>;

export interface CrewModelsOptions {
  stateFile: string;
  budgetUsd: number;
  /** The most one call may cost; reserved before it. */
  perCallCapUsd: number;
  /** OLLAMA_MODEL; without it there is no fallback and DeepSeek stays. */
  ollamaModel: string | null;
  log: RunLog;
}

const usdProvider: ModelProvider = {
  id: USD_ROUTE,
  supports: ["text"],
  honorsMaxOutputTokens: true,
  billing: "paid",
  hardBudget: { estimateInputTokens: () => 1 },
  generate: () => Promise.reject(new Error("the crew's spend route is never called")),
};

const reservation = (capUsd: number): ModelRequest => ({
  agent: { id: "crew", name: "Crew", instructions: "", model: USD_ROUTE },
  messages: [],
  tools: [],
  modalities: ["text"],
  maxOutputTokens: Math.max(1, Math.round(capUsd * MICRO)),
});

async function writeAtomic(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, contents, "utf8");
  await rename(`${path}.tmp`, path);
}

async function readState(path: string): Promise<State> {
  const fresh: State = { spentUsd: 0, route: "deepseek", providerErrorsInARow: 0 };
  if (!existsSync(path)) return fresh;
  const parsed = StateSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
  return parsed.success ? parsed.data : fresh;
}

export class CrewModels {
  private readonly options: CrewModelsOptions;
  private readonly ledger: OmegaSpendBudgetLedger;
  private state: State;

  private constructor(options: CrewModelsOptions, state: State) {
    this.options = options;
    this.state = state;
    const micros = Math.round(state.spentUsd * MICRO);
    this.ledger = createSpendBudgetLedger({
      id: "tarantula-shift",
      policy: { maxRunUsd: options.budgetUsd, mode: "block", priceTable: { [USD_ROUTE]: { inputPerMillionUsd: 1, outputPerMillionUsd: 1 } } },
      initialSpend: { inputTokens: 0, outputTokens: micros, totalTokens: micros, usd: state.spentUsd },
    });
  }

  static async open(options: CrewModelsOptions): Promise<CrewModels> {
    return new CrewModels(options, await readState(options.stateFile));
  }

  get spentUsd(): number {
    return this.state.spentUsd;
  }

  get route(): Route {
    const model = this.options.ollamaModel;
    if (this.state.route === "ollama" && model !== null) {
      return { name: "ollama", args: ["--build-provider-profile", "crew_ollama", "--build-base-model", model] };
    }
    return { name: "deepseek", args: [] };
  }

  /** Runs one model call if the budget allows it, and records its cost and provider health. */
  async call<T>(label: string, target: string | null, run: (route: Route) => Promise<{ value: T; outcome: CallOutcome }>): Promise<Guarded<T>> {
    const reserved = await this.reserve(label, target);
    if (reserved === null) return { kind: "budget_reached", spentUsd: this.state.spentUsd, budgetUsd: this.options.budgetUsd };
    const route = this.route;
    let result: { value: T; outcome: CallOutcome };
    try {
      result = await run(route);
    } catch (error) {
      await this.settle(reserved, { cost: 0, answered: false, providerError: false });
      throw error;
    }
    await this.settle(reserved, result.outcome);
    await this.track(result.outcome, label, target);
    return { kind: "ran", value: result.value, route: route.name };
  }

  /**
   * Reserves the full per-call cap, or refuses. The ledger would shrink a reservation to what is left, but
   * a Tirion call cannot be held to a smaller cap, so a call whose full cap no longer fits is not made.
   */
  private async reserve(label: string, target: string | null) {
    const request = reservation(this.options.perCallCapUsd);
    let refusal: string;
    try {
      const reserved = await this.ledger.reserve(usdProvider, request);
      if (reserved.maxOutputTokens >= (request.maxOutputTokens ?? 0)) return reserved;
      await this.ledger.settle(reserved, "not_dispatched");
      refusal = `less than the per-call cap of $${this.options.perCallCapUsd} is left`;
    } catch (error) {
      if (!(error instanceof OmegaSpendBudgetExceededError)) throw error;
      refusal = error.message;
    }
    const detail = { call: label, spent_usd: this.state.spentUsd, budget_usd: this.options.budgetUsd, reason: refusal };
    await this.options.log({ agent: "crew", step: "budget", target, outcome: "budget_reached", detail, cost_usd: 0 });
    return null;
  }

  private async settle(reserved: Awaited<ReturnType<OmegaSpendBudgetLedger["reserve"]>>, outcome: CallOutcome): Promise<void> {
    const micros = Math.round(outcome.cost * MICRO);
    try {
      if (outcome.answered) await this.ledger.settle(reserved, "completed", { inputTokens: 0, outputTokens: micros, totalTokens: micros });
      else await this.ledger.settle(reserved, "not_dispatched");
    } catch (error) {
      // A call that cost more than its cap is still charged in full; the ledger refuses the next one.
      if (!(error instanceof OmegaSpendBudgetExceededError)) throw error;
    }
    this.state = { ...this.state, spentUsd: this.ledger.snapshot().usd };
    await writeAtomic(this.options.stateFile, JSON.stringify(this.state));
  }

  private async track(outcome: CallOutcome, label: string, target: string | null): Promise<void> {
    const errors = outcome.providerError ? this.state.providerErrorsInARow + 1 : 0;
    this.state = { ...this.state, providerErrorsInARow: errors };
    if (errors >= 2 && this.state.route === "deepseek") await this.switchToOllama(label, target);
    await writeAtomic(this.options.stateFile, JSON.stringify(this.state));
  }

  private async switchToOllama(label: string, target: string | null): Promise<void> {
    const model = this.options.ollamaModel;
    const detail = { after: label, provider_errors_in_a_row: this.state.providerErrorsInARow, ollama_model: model };
    if (model === null) {
      await this.options.log({ agent: "crew", step: "model_switch", target, outcome: "no_fallback", detail, cost_usd: 0 });
      return;
    }
    this.state = { ...this.state, route: "ollama", providerErrorsInARow: 0 };
    await this.options.log({ agent: "crew", step: "model_switch", target, outcome: "switched_to_ollama", detail, cost_usd: 0 });
  }
}
