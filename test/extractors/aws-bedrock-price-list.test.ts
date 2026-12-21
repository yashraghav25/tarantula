import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-bedrock-price-list.ts";
import { validRows } from "./helpers.ts";

describe("aws-bedrock-price-list extractor", () => {
  it("reads standard on-demand text token prices per 1M from the region file and skips the index", async () => {
    const rows = await validRows("aws-bedrock-price-list", extract, ["region_index.json", "us-east-1.json"]);
    expect(rows.map((r) => [r.provider, r.model, r.region, r.input_usd_per_1m, r.output_usd_per_1m])).toEqual([
      ["Z AI", "GLM 4.7", "us-east-1", 0.6, 2.2],
      ["Google", "Gemma 3 4B", "us-east-1", 0.04, 0.08],
      ["Amazon", "Nova 2.0 Pro", "us-east-1", 1.25, 5],
    ]);
    expect(rows.every((r) => String(r.source_url).endsWith("/us-east-1/index.json"))).toBe(true);
  });
});
