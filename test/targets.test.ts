import { describe, expect, it } from "vitest";
import { buildPrompt } from "../src/builder/prompt.ts";
import { checkRows } from "../src/extractors/contract.ts";
import { loadTargets, numberFieldsOf, parseTargets, refreshOf, type Target } from "../src/targets.ts";

describe("targets.yaml", () => {
  it("loads the night's sources in the order the Builder works through them", async () => {
    const targets = await loadTargets();
    const round = ["noaa-solar-wind", "crossref-new-works", "models-dev-prices", "litellm-prices", "noaa-kp-index", "noaa-space-alerts", "federal-register-latest"];
    const aws = ["aws-polly", "aws-transcribe", "aws-translate", "aws-comprehend", "aws-rekognition", "aws-textract", "aws-kendra", "aws-lambda"];
    const daily = [
      ...aws,
      "frankfurter-rates", "us-treasury-debt", "us-treasury-rates", "us-treasury-exchange-rates",
      "openfda-food-recalls", "openfda-drug-recalls", "openfda-device-recalls", "openfda-drug-shortages",
      "endoflife-nodejs", "endoflife-python", "endoflife-postgresql", "endoflife-kubernetes",
      "nobel-prizes", "met-museum-departments",
    ];
    const gate = ["hacker-news-front-page", "openrouter-models", "reddit-machine-learning", "nws-severe-alerts", "cisa-known-exploited", "bank-of-canada-fx", "uk-carbon-intensity"];
    const existing = ["azure-retail-prices", "aws-bedrock-price-list", "aws-bedrock-foundation-models"];
    expect(targets.map((t) => t.id)).toEqual([...existing, ...round, ...daily, "openai-pricing-page", ...gate]);
    expect(targets).toHaveLength(40);
    const added = targets.filter((t) => !existing.includes(t.id) && t.id !== "openai-pricing-page");
    for (const t of added) expect([t.id, t.kind, t.min_delay_seconds, t.fields.slice(-2)]).toEqual([t.id, "api", 10, ["source_url", "seen_date"]]);
    expect(added.filter((t) => refreshOf(t) === "round").map((t) => t.id)).toEqual(round);
    const bedrockFollow = targets.find((t) => t.id === "aws-bedrock-price-list")?.follow;
    for (const id of aws) {
      const t = targets.find((target) => target.id === id);
      expect(t?.follow).toEqual({ ...bedrockFollow, only: ["us-east-1"], max_pages: 2 });
      expect(t && numberFieldsOf(t)).toEqual(["price_usd"]);
    }
    const [bedrock, foundation] = ["aws-bedrock-price-list", "aws-bedrock-foundation-models"].map((id) => targets.find((t) => t.id === id));
    expect({ ...foundation, id: "x", url: "x" }).toEqual({ ...bedrock, id: "x", url: "x" });
    for (const t of targets) expect(t.terms_url).toMatch(/^https:\/\//);
  });

  it("defaults min_delay_seconds to 10", () => {
    const [target] = parseTargets(
      "targets:\n  - {id: a, kind: api, url: 'https://a.example/x', terms_url: 'https://a.example/t', fields: [x]}\n",
    );
    expect(target?.min_delay_seconds).toBe(10);
  });

  it("defaults refresh to round and number_fields to none, and reads both", () => {
    const [plain, daily] = parseTargets(
      "targets:\n" +
        "  - {id: a, kind: api, url: 'https://a.example/x', terms_url: 'https://a.example/t', fields: [x]}\n" +
        "  - {id: b, kind: api, url: 'https://b.example/x', terms_url: 'https://b.example/t', fields: [x, n], refresh: daily, number_fields: [n]}\n",
    );
    expect(plain && [refreshOf(plain), numberFieldsOf(plain)]).toEqual(["round", []]);
    expect(daily && [refreshOf(daily), numberFieldsOf(daily)]).toEqual(["daily", ["n"]]);
  });

  it("rejects a number field that is not in fields, and an unknown refresh", () => {
    const row = (extra: string) => `targets:\n  - {id: a, kind: api, url: 'https://a.example/x', terms_url: 'https://a.example/t', fields: [x], ${extra}}\n`;
    expect(() => parseTargets(row("number_fields: [y]"))).toThrow(/number field y is not in fields/);
    expect(() => parseTargets(row("number_fields: [source_url]"))).toThrow(/not in fields/);
    expect(() => parseTargets(row("refresh: hourly"))).toThrow();
  });

  it("rejects an unknown kind, a non-https url and duplicate ids", () => {
    const row = (id: string, kind = "api", url = "https://a.example/x") =>
      `  - {id: ${id}, kind: ${kind}, url: '${url}', terms_url: 'https://a.example/t', fields: [x]}\n`;
    expect(() => parseTargets(`targets:\n${row("a", "feed")}`)).toThrow();
    expect(() => parseTargets(`targets:\n${row("a", "api", "http://a.example/x")}`)).toThrow();
    expect(() => parseTargets(`targets:\n${row("a")}${row("a")}`)).toThrow(/unique/);
    expect(() => parseTargets(`targets:\n${row("shared")}`)).toThrow(/reserved/);
    expect(() => parseTargets(`targets:\n${row("contract")}`)).toThrow(/reserved/);
  });
});

describe("number fields", () => {
  const SEEN = "2026-12-22";
  const target: Target = {
    id: "demo",
    kind: "api",
    url: "https://a.example/x",
    terms_url: "https://a.example/t",
    fields: ["model", "context_tokens", "input_usd_per_1m"],
    min_delay_seconds: 0,
    number_fields: ["context_tokens", "input_usd_per_1m"],
  };
  const row = (overrides: Record<string, unknown> = {}) => ({ model: "m", context_tokens: 128000, input_usd_per_1m: 1.5, source_url: "https://a.example/x", seen_date: SEEN, ...overrides });

  it("must be finite numbers, while other fields stay non-empty strings and _usd_per_1m keeps its rule", () => {
    expect(checkRows(target, [row(), row({ context_tokens: -1 })], SEEN).ok).toBe(true);
    expect(checkRows(target, [row({ context_tokens: "128k" })], SEEN).ok).toBe(false);
    expect(checkRows(target, [row({ context_tokens: Number.POSITIVE_INFINITY })], SEEN).ok).toBe(false);
    expect(checkRows(target, [row({ model: 3 })], SEEN).ok).toBe(false);
    expect(checkRows(target, [row({ input_usd_per_1m: -1 })], SEEN).ok).toBe(false);
    expect(checkRows({ ...target, number_fields: [] }, [row()], SEEN).ok).toBe(false);
  });

  it("are named in the Builder's prompt", () => {
    const prompt = (t: Target) => buildPrompt({ target: t, kind: "new", fixtureFiles: [], pages: [], evidence: null });
    expect(prompt(target)).toContain("`context_tokens` is a finite number (JSON numbers, not strings); the others are non-empty strings.");
    expect(prompt({ ...target, number_fields: undefined })).toContain("per 1M tokens; the others are non-empty strings.");
  });
});
