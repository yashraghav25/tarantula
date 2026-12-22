import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-textract.ts";
import { SEEN, fixturePages, target, validRows } from "./helpers.ts";

const OFFER_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonTextract/20261118001926/us-east-1/index.json";

describe("aws-textract extractor", () => {
  it("turns us-east-1 offer dimensions into validated rows, ignoring the region index", async () => {
    const rows = await validRows("aws-textract", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(66);
    expect(new Set(rows.map((r) => r.sku)).size).toBe(36);
    expect(rows[0]).toEqual({
      service: "Amazon Textract",
      sku: "A9TNAGWQ34USJP26",
      region: "us-east-1",
      usage_type: "USE1-SyncSignaturesPagesProcessed",
      unit: "Pages",
      description: "SyncPagesProcessed: 0 - 1M Signatures pages processed per month, 3.5 USD per 1000 pages",
      price_usd: 0.0035,
      source_url: OFFER_URL,
      seen_date: SEEN,
    });
    expect(rows.slice(-1)).toEqual([
      {
        service: "Amazon Textract",
        sku: "65PDAR684HV4F68P",
        region: "us-east-1",
        usage_type: "USE1-SyncCustomQueriesPagesProcessed",
        unit: "Pages",
        description: "$0.015 per page for SyncCustomQueriesPagesProcessed in US East (N. Virginia);[1000000 to Inf] pages tier",
        price_usd: 0.015,
        source_url: OFFER_URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("produces nothing from the region index alone", async () => {
    const pages = fixturePages("aws-textract", ["page-1.json"]);
    expect(extract({ target: await target("aws-textract"), pages, seenDate: SEEN })).toEqual([]);
  });
});
