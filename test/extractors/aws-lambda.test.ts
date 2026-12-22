import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-lambda.ts";
import { SEEN, fixturePages, target, validRows } from "./helpers.ts";

const REGION_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSLambda/20261210235912/us-east-1/index.json";

describe("aws-lambda extractor", () => {
  it("reads every on-demand dimension from the us-east-1 offer file and skips the region index", async () => {
    const rows = await validRows("aws-lambda", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(611);
    expect(new Set(rows.map((r) => r.sku)).size).toBe(607);
    expect(rows[0]).toEqual({
      service: "AWS Lambda",
      sku: "PMC9N5C923BP22G8",
      region: "us-east-1",
      usage_type: "Lambda-Managed-Instances-c9g.24xlarge-Management-Hours",
      unit: "Hours",
      description: "$0.625968 per Hour for Lambda-Managed-Instances-c9g.24xlarge-Management-Hours in US East (N. Virginia)",
      price_usd: 0.625968,
      source_url: REGION_URL,
      seen_date: SEEN,
    });
    expect(rows.filter((r) => r.sku === "TG3M4CAGBA3NYQBH").map((r) => [r.description, r.price_usd])).toEqual([
      ["AWS Lambda - Total Compute - US East (Northern Virginia)-Tier-1", 0.0000166667],
      ["AWS Lambda - Total Compute - US East (Northern Virginia)-Tier-2", 0.000015],
      ["AWS Lambda - Total Compute - US East (Northern Virginia)-Tier-3", 0.0000133334],
    ]);
    expect(rows.every((r) => r.source_url === REGION_URL && r.service === "AWS Lambda" && r.region === "us-east-1")).toBe(true);
  });

  it("returns no rows for the region index alone", async () => {
    const t = await target("aws-lambda");
    expect(extract({ target: t, pages: fixturePages("aws-lambda", ["page-1.json"]), seenDate: SEEN })).toEqual([]);
  });
});
