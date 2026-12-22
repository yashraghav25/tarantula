import { describe, expect, it } from "vitest";
import { extract, parseMeter, stripUnitSuffix } from "../../src/extractors/azure-retail-prices.ts";
import { SEEN, target, validRows } from "./helpers.ts";

describe("azure-retail-prices extractor", () => {
  it("pairs input and output meters into valid rows across both pages", async () => {
    const rows = await validRows("azure-retail-prices", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(4);
    expect(rows).toContainEqual({
      provider: "Azure OpenAI",
      model: "o1 1217 Data Zone",
      region: "polandcentral",
      input_usd_per_1m: 16.5,
      output_usd_per_1m: 66,
      source_url: "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27",
      seen_date: SEEN,
    });
    expect(new Set(rows.map((r) => r.source_url)).size).toBe(2);
  });

  it("reads meter names and skips cached, batch and non-token meters", () => {
    expect(parseMeter("Command A Plus Inp DZ 1M Tokens")).toEqual({ side: "input", key: "Command A Plus DZ" });
    expect(parseMeter("Command A Plus Opt DZ 1M Tokens")).toEqual({ side: "output", key: "Command A Plus DZ" });
    expect(parseMeter("FW GLM 5.4 Cd Inp- Global 1M Tokens")).toBeNull();
    expect(parseMeter("5.4 pro Batch inp Dz 1M Tokens")).toBeNull();
    expect(parseMeter("Provisioned Managed Regional Unit")).toBeNull();
  });

  it("strips the unit suffix as before", () => {
    expect(stripUnitSuffix("Command A Inp DZ 1M Tokens")).toBe("Command A Inp DZ");
    expect(stripUnitSuffix("Phi-4-Output-FT  tokens")).toBe("Phi-4-Output-FT");
    expect(stripUnitSuffix("Foo1M Tokens")).toBe("Foo");
    expect(stripUnitSuffix("FooTokens")).toBe("Foo");
    expect(stripUnitSuffix("Provisioned Unit")).toBe("Provisioned Unit");
  });

  it("finishes quickly on long hostile meter names", () => {
    const hostile = [`${" ".repeat(200_000)}x`, `${" \t".repeat(100_000)}Token`, `${"- ".repeat(100_000)}1M Token`];
    const started = performance.now();
    for (const name of hostile) parseMeter(name);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("returns no rows for a page with no items", async () => {
    const page = { url: "https://prices.azure.com/x", contentType: null, body: '{"Items":[]}' };
    expect(extract({ target: await target("azure-retail-prices"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
