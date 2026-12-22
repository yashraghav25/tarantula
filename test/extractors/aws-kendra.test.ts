import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-kendra.ts";
import { SEEN, fixturePages, target, validRows } from "./helpers.ts";

const INDEX_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonKendra/current/region_index.json";
const REGION_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonKendra/20260911124443/us-east-1/index.json";

function offerPage(body: unknown) {
  return { url: REGION_URL, contentType: "application/json", body: JSON.stringify(body) };
}

describe("aws-kendra extractor", () => {
  it("reads every on-demand dimension from the us-east-1 offer file, not the index", async () => {
    const rows = await validRows("aws-kendra", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(15);
    expect(new Set(rows.map((r) => r.sku)).size).toBe(15);
    expect(rows[0]).toEqual({
      service: "Amazon Kendra",
      sku: "B8Q8MAYNCJWTDMVH",
      region: "us-east-1",
      usage_type: "USE1-KendraStorageCapacityUnit",
      unit: "hours",
      description: "Amazon Kendra Additional Storage Capacity Unit - $3.50 per hour in US East (N. Virginia)",
      price_usd: 3.5,
      source_url: REGION_URL,
      seen_date: SEEN,
    });
    expect(rows.at(-1)).toMatchObject({
      sku: "9FQP6WJVBSMH9TCY",
      usage_type: "USE1-Kendra-GenAI-Ent-Addl-StorageCap",
      unit: "hours",
      price_usd: 0.25,
      source_url: REGION_URL,
    });
    expect(rows.every((r) => r.source_url === REGION_URL && r.service === "Amazon Kendra" && r.region === "us-east-1")).toBe(true);
  });

  it("yields nothing when only the region index page is given", async () => {
    const t = await target("aws-kendra");
    expect(extract({ target: t, pages: fixturePages("aws-kendra", ["page-1.json"]), seenDate: SEEN })).toEqual([]);
  });

  it("drops dimensions without a finite USD price and products without standard attributes", async () => {
    const t = await target("aws-kendra");
    const page = offerPage({
      products: {
        MISSING: { sku: "MISSING", attributes: { servicename: "Amazon Kendra" } },
        VALID: {
          sku: "VALID",
          attributes: { servicename: "Amazon Kendra", regionCode: "us-east-1", usagetype: "USE1-Valid" },
        },
      },
      terms: {
        OnDemand: {
          VALID: {
            TERM: {
              priceDimensions: {
                BAD: { unit: "hours", description: "no price", pricePerUnit: { USD: "not-a-number" } },
                GOOD: { unit: "hours", description: "valid dimension", pricePerUnit: { USD: "0.07" } },
              },
            },
          },
        },
      },
    });
    expect(extract({ target: t, pages: [page], seenDate: SEEN })).toEqual([
      {
        service: "Amazon Kendra",
        sku: "VALID",
        region: "us-east-1",
        usage_type: "USE1-Valid",
        unit: "hours",
        description: "valid dimension",
        price_usd: 0.07,
        source_url: REGION_URL,
        seen_date: SEEN,
      },
    ]);
  });
});
