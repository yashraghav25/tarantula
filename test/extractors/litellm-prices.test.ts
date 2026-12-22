import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/litellm-prices.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

describe("litellm-prices extractor", () => {
  it("converts per-token fixture prices to USD per 1M tokens", async () => {
    const rows = await validRows("litellm-prices", extract, ["page-1.json"]);
    expect(rows).toHaveLength(5254);
    expect(rows[0]).toEqual({
      provider: "azure",
      model: "azure/gpt-realtime-2.1-2026-07-07",
      input_usd_per_1m: 4,
      output_usd_per_1m: 24,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      provider: "azure",
      model: "azure/gpt-realtime-2.1-mini-2026-07-07",
      input_usd_per_1m: 0.6,
      output_usd_per_1m: 2.4,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(new Set(rows.map((row) => row.source_url))).toEqual(new Set([URL]));
  });

  it("leaves out entries missing a price and the sample spec", async () => {
    const rows = await validRows("litellm-prices", extract, ["page-1.json"]);
    const models = new Set(rows.map((row) => row.model));
    expect(models.has("azure/gpt-realtime-translate-2026-05-06")).toBe(false);
    expect(models.has("sample_spec")).toBe(false);
  });

  it("skips entries with invalid fields or no provider", async () => {
    const body = JSON.stringify({
      good: { litellm_provider: "openai", input_cost_per_token: 1.25e-6, output_cost_per_token: 2.5e-6 },
      noProvider: { input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
      negative: { litellm_provider: "openai", input_cost_per_token: -1e-6, output_cost_per_token: 1e-6 },
      textPrice: { litellm_provider: "openai", input_cost_per_token: "1e-6", output_cost_per_token: 1e-6 },
      blankProvider: { litellm_provider: "  ", input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
    });
    const page = { url: URL, contentType: "application/json", body };
    expect(extract({ target: await target("litellm-prices"), pages: [page], seenDate: SEEN })).toEqual([
      {
        provider: "openai",
        model: "good",
        input_usd_per_1m: 1.25,
        output_usd_per_1m: 2.5,
        source_url: URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("returns no rows for an empty model map", async () => {
    const page = { url: URL, contentType: "application/json", body: "{}" };
    expect(extract({ target: await target("litellm-prices"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
