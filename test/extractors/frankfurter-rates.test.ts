import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/frankfurter-rates.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL = "https://api.frankfurter.dev/v1/latest?base=USD";

describe("frankfurter-rates extractor", () => {
  it("emits one valid row per quoted currency from the fixture", async () => {
    const rows = await validRows("frankfurter-rates", extract, ["page-1.json"]);
    expect(rows).toHaveLength(29);
    expect(rows).toContainEqual({
      base: "USD",
      currency: "EUR",
      rate: 0.93545,
      rate_date: "2026-12-22",
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows.every((r) => typeof r.rate === "number" && r.base === "USD")).toBe(true);
  });

  it("skips malformed rates and missing fields without inventing values", async () => {
    const body = JSON.stringify({
      base: "USD",
      date: "2026-12-22",
      rates: { AUD: 1.5, BAD: "1.2", INF: null },
    });
    const page = { url: URL, contentType: "application/json", body };
    const rows = extract({ target: await target("frankfurter-rates"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      { base: "USD", currency: "AUD", rate: 1.5, rate_date: "2026-12-22", source_url: URL, seen_date: SEEN },
    ]);
  });
});
