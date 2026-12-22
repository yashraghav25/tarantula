import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-transcribe.ts";
import { SEEN, target, validRows } from "./helpers.ts";

describe("aws-transcribe extractor", () => {
  it("reads every product's on-demand price dimensions from the region file and skips the index", async () => {
    const rows = await validRows("aws-transcribe", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(39);
    expect(rows).toContainEqual({
      service: "Amazon Transcribe",
      sku: "XG5JYDUXJ2JRGBD9",
      region: "us-east-1",
      usage_type: "USE1-TranscribeAudio",
      unit: "second",
      description: "$0.0001 per second for TranscribeAudio in US East (N. Virginia)",
      price_usd: 0.0001,
      source_url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/transcribe/20261121010841/us-east-1/index.json",
      seen_date: SEEN,
    });
    const streamingTiers = rows.filter((r) => r.sku === "Y8A53BNMJVW5XZ55").map((r) => r.price_usd);
    expect(streamingTiers).toEqual([0.0005, 0.00031, 0.00023, 0.00019]);
    expect(rows.every((r) => String(r.source_url).endsWith("/us-east-1/index.json"))).toBe(true);
  });

  it("leaves out products and dimensions missing a required field or USD price", async () => {
    const body = JSON.stringify({
      products: {
        COMPLETE: {
          sku: "COMPLETE",
          attributes: { servicename: "Amazon Transcribe", regionCode: "us-east-1", usagetype: "USE1-Complete" },
        },
        NOSERVICE: { sku: "NOSERVICE", attributes: { regionCode: "us-east-1", usagetype: "USE1-NoService" } },
        NODIMENSIONS: {
          sku: "NODIMENSIONS",
          attributes: { servicename: "Amazon Transcribe", regionCode: "us-east-1", usagetype: "USE1-NoDimensions" },
        },
      },
      terms: {
        OnDemand: {
          COMPLETE: {
            T1: {
              priceDimensions: {
                D1: { unit: "seconds", description: "per second", pricePerUnit: { USD: "0.0001" } },
                D2: { unit: "seconds", description: "not a number", pricePerUnit: { USD: "n/a" } },
                D3: { unit: "seconds", pricePerUnit: { USD: "0.0002" } },
              },
            },
          },
        },
      },
    });
    const page = {
      url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/transcribe/x/us-east-1/index.json",
      contentType: "application/json",
      body,
    };
    const rows = extract({ target: await target("aws-transcribe"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        service: "Amazon Transcribe",
        sku: "COMPLETE",
        region: "us-east-1",
        usage_type: "USE1-Complete",
        unit: "seconds",
        description: "per second",
        price_usd: 0.0001,
        source_url: page.url,
        seen_date: SEEN,
      },
    ]);
  });
});
