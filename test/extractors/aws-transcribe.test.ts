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

  it("keeps only complete rows from an offer page, falling back to the service code", async () => {
    const body = JSON.stringify({
      products: {
        OK: { sku: "OK", attributes: { servicecode: "Transcribe", regionCode: "eu-west-1", usagetype: "EU-Transcribe" } },
        BLANK_SERVICE: { sku: "BLANK_SERVICE", attributes: { servicename: "  ", regionCode: "eu-west-1", usagetype: "EU-Blank" } },
        NO_DIMENSIONS: { sku: "NO_DIMENSIONS", attributes: { servicename: "Amazon Transcribe", regionCode: "eu-west-1", usagetype: "EU-None" } },
      },
      terms: {
        OnDemand: {
          OK: {
            "OK.T1": {
              priceDimensions: {
                good: { unit: "second", description: "per second", pricePerUnit: { USD: "0.00024" } },
                blankDescription: { unit: "second", description: " ", pricePerUnit: { USD: "0.00024" } },
                nanPrice: { unit: "second", description: "free?", pricePerUnit: { USD: "NaN" } },
              },
            },
          },
          BLANK_SERVICE: { T1: { priceDimensions: { D1: { unit: "second", description: "per second", pricePerUnit: { USD: "1" } } } } },
        },
      },
    });
    const url = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/transcribe/v/eu-west-1/index.json";
    const rows = extract({
      target: await target("aws-transcribe"),
      pages: [{ url, contentType: "application/json", body }],
      seenDate: SEEN,
    });
    expect(rows.map((r) => [r.sku, r.service, r.usage_type, r.price_usd, r.source_url])).toEqual([
      ["OK", "Transcribe", "EU-Transcribe", 0.00024, url],
    ]);
  });
});
