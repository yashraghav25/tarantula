import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CrewModels, type CallOutcome, type Route } from "../src/crew/models.ts";
import { createRunLog, type RunLogLine } from "../src/runlog.ts";

const AT = new Date(2026, 11, 22, 2, 0, 0);

async function setup(overrides: { budgetUsd?: number; ollamaModel?: string | null } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "tarantula-models-"));
  const options = {
    stateFile: join(dir, "models.json"),
    budgetUsd: overrides.budgetUsd ?? 2,
    perCallCapUsd: 0.25,
    ollamaModel: overrides.ollamaModel === undefined ? "qwen2.5-coder:7b" : overrides.ollamaModel,
    log: createRunLog({ dir: join(dir, "runs"), now: () => AT }),
  };
  const lines = async (): Promise<RunLogLine[]> =>
    (await readFile(join(dir, "runs", "2026-12-22.jsonl"), "utf8").catch(() => "")).trimEnd().split("\n").filter(Boolean).map((l) => JSON.parse(l) as RunLogLine);
  return { dir, options, lines };
}

const ok = (cost: number): CallOutcome => ({ cost, answered: true, providerError: false });
const dropped: CallOutcome = { cost: 0, answered: false, providerError: true };

async function callWith(models: CrewModels, outcome: CallOutcome) {
  const routes: Route[] = [];
  const result = await models.call("verdict", "demo", async (route) => {
    routes.push(route);
    return { value: "done", outcome };
  });
  return { result, routes };
}

describe("crew model guard", () => {
  it("counts Tirion's reported cost against the shift budget, and stops before a call whose cap no longer fits", async () => {
    const { options, lines } = await setup({ budgetUsd: 0.5 });
    const models = await CrewModels.open(options);
    expect((await callWith(models, ok(0.1))).result.kind).toBe("ran");
    expect((await callWith(models, ok(0.1))).result.kind).toBe("ran");
    expect((await callWith(models, ok(0.1))).result.kind).toBe("ran");
    expect(models.spentUsd).toBeCloseTo(0.3, 6);

    const third = await callWith(models, ok(0.05));
    expect(third.result).toMatchObject({ kind: "budget_reached" });
    expect(third.routes).toEqual([]);
    expect((await lines()).at(-1)).toMatchObject({ step: "budget", outcome: "budget_reached" });
  });

  it("charges nothing for a call the provider never answered", async () => {
    const { options } = await setup();
    const models = await CrewModels.open(options);
    await callWith(models, { cost: 0, answered: false, providerError: false });
    expect(models.spentUsd).toBe(0);
  });

  it("keeps the spend across a restart", async () => {
    const { options } = await setup({ budgetUsd: 0.5 });
    await callWith(await CrewModels.open(options), ok(0.2));
    const reopened = await CrewModels.open(options);
    expect(reopened.spentUsd).toBeCloseTo(0.2, 6);
    expect((await callWith(reopened, ok(0.1))).result.kind).toBe("ran");
    expect((await callWith(reopened, ok(0.01))).result.kind).toBe("budget_reached");
    expect(reopened.spentUsd).toBeCloseTo(0.3, 6);
  });

  it("switches to Ollama after two provider errors in a row, logs it, and stays there after a restart", async () => {
    const { options, lines } = await setup();
    const models = await CrewModels.open(options);
    await callWith(models, dropped);
    await callWith(models, ok(0.01));
    await callWith(models, dropped);
    expect(models.route.name).toBe("deepseek");
    await callWith(models, dropped);
    expect(models.route).toEqual({ name: "ollama", args: ["--build-provider-profile", "crew_ollama", "--build-base-model", "qwen2.5-coder:7b"] });
    expect((await lines()).filter((l) => l.step === "model_switch")).toEqual([expect.objectContaining({ outcome: "switched_to_ollama" })]);

    const reopened = await CrewModels.open(options);
    const { routes } = await callWith(reopened, ok(0));
    expect(routes[0]?.name).toBe("ollama");
  });

  it("logs that there is no fallback when OLLAMA_MODEL is not set, and stays on DeepSeek", async () => {
    const { options, lines } = await setup({ ollamaModel: null });
    const models = await CrewModels.open(options);
    await callWith(models, dropped);
    await callWith(models, dropped);
    expect(models.route.name).toBe("deepseek");
    expect((await lines()).at(-1)).toMatchObject({ step: "model_switch", outcome: "no_fallback" });
  });
});
