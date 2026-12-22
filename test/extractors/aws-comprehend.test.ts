import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-comprehend.ts";
import { SEEN, fixturePages, target, validRows } from "./helpers.ts";

const REGION_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/comprehend/20260911124625/us-east-1/index.json";

describe("aws-comprehend extractor", () => {
  it("emits one row per on-demand dimension of the us-east-1 region file and skips the region index", async () => {
    const rows = await validRows("aws-comprehend", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(48);
    expect(new Set(rows.map((r) => r.sku)).size).toBe(22);
    expect(rows[0]).toEqual({
      service: "Amazon Comprehend",
      sku: "CDX93M2QU52N49WM",
      region: "us-east-1",
      usage_type: "USE1-DetectTgtSentiment",
      unit: "Unit",
      description: "USD 1.0E-4 per Unit for DetectTgtSentiment:DetectTgtSentiment in US East (N. Virginia)",
      price_usd: 0.0001,
      source_url: REGION_URL,
      seen_date: SEEN,
    });
    expect(rows.at(-1)).toMatchObject({
      sku: "GZN9VE3RAQSRNCJU",
      usage_type: "USE1-EntityRecognizer-Time",
      unit: "seconds",
      price_usd: 0.000833,
      source_url: REGION_URL,
    });
    expect(rows.every((r) => r.source_url === REGION_URL && r.service === "Amazon Comprehend")).toBe(true);
  });

  it("returns no rows from the region index by itself", async () => {
    const t = await target("aws-comprehend");
    const pages = fixturePages("aws-comprehend", ["page-1.json"]);
    expect(extract({ target: t, pages, seenDate: SEEN })).toEqual([]);
  });

  it("omits products lacking region or usage type and dimensions lacking a usable USD price", async () => {
    const body = JSON.stringify({
      products: {
        NOATTR: { sku: "NOATTR", attributes: { servicename: "Amazon Comprehend" } },
        KEEP: {
          sku: "KEEP",
          attributes: { servicename: "Amazon Comprehend", regionCode: "us-east-1", usagetype: "USE1-Keep" },
        },
      },
      terms: {
        OnDemand: {
          KEEP: {
            T: {
              priceDimensions: {
                A: { unit: "Unit", description: "tier one", pricePerUnit: { USD: "0.25" } },
                B: { unit: "Unit", description: "blank price", pricePerUnit: { USD: "  " } },
              },
            },
          },
        },
      },
    });
    const page = { url: REGION_URL, contentType: "application/json", body };
    const rows = extract({ target: await target("aws-comprehend"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        service: "Amazon Comprehend",
        sku: "KEEP",
        region: "us-east-1",
        usage_type: "USE1-Keep",
        unit: "Unit",
        description: "tier one",
        price_usd: 0.25,
        source_url: REGION_URL,
        seen_date: SEEN,
      },
    ]);
  });
});
