import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/models-dev-prices.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL = "https://models.dev/api.json";

describe("models-dev-prices extractor", () => {
  it("reads provider models with both prices from the fixture", async () => {
    const rows = await validRows("models-dev-prices", extract, ["page-1.json"]);
    expect(rows).toHaveLength(10301);
    expect(rows[0]).toEqual({
      provider: "Moneo",
      model: "deepseek-v4-flash:web",
      input_usd_per_1m: 0.15,
      output_usd_per_1m: 0.3,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(new Set(rows.map((row) => row.source_url))).toEqual(new Set([URL]));
  });

  it("leaves out a model with no cost", async () => {
    const rows = await validRows("models-dev-prices", extract, ["page-1.json"]);
    expect(rows.some((row) => row.provider === "Tencent Token Plan" && row.model === "hy3")).toBe(false);
  });

  it("skips malformed providers and models", async () => {
    const body = JSON.stringify({
      good: {
        name: "Good",
        models: {
          ok: { id: "ok", cost: { input: 1, output: 2 } },
          noOutput: { id: "noOutput", cost: { input: 1 } },
          negative: { id: "negative", cost: { input: -1, output: 2 } },
        },
      },
      bad: { models: {} },
    });
    const page = { url: URL, contentType: "application/json", body };
    expect(extract({ target: await target("models-dev-prices"), pages: [page], seenDate: SEEN })).toEqual([
      {
        provider: "Good",
        model: "ok",
        input_usd_per_1m: 1,
        output_usd_per_1m: 2,
        source_url: URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("returns no rows for an empty provider map", async () => {
    const page = { url: URL, contentType: "application/json", body: "{}" };
    expect(extract({ target: await target("models-dev-prices"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
