import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-polly.ts";
import { SEEN, target, validRows } from "./helpers.ts";

describe("aws-polly extractor", () => {
  it("reads every product's on-demand price dimension from the region file and skips the index", async () => {
    const rows = await validRows("aws-polly", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(5);
    expect(rows).toContainEqual({
      service: "Amazon Polly",
      sku: "RCV3WGXXBMMZTDSA",
      region: "us-east-1",
      usage_type: "USE1-SynthesizeSpeechNeural-Characters",
      unit: "Characters",
      description: "$16 per million characters for SynthesizeSpeechNeural-Characters in US East (N. Virginia)",
      price_usd: 0.000016,
      source_url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonPolly/20261022171403/us-east-1/index.json",
      seen_date: SEEN,
    });
    expect(rows.map((r) => [r.sku, r.usage_type, r.price_usd])).toEqual([
      ["MRCD29M27PERFRNX", "USE1-SynthesizeSpeechGenerative-Characters", 0.00003],
      ["RCV3WGXXBMMZTDSA", "USE1-SynthesizeSpeechNeural-Characters", 0.000016],
      ["KQ7PUQCHEBQR9339", "USE1-SynthesizeSpeechLongForm-Characters", 0.0001],
      ["ER373ARSWJWECU6E", "USE1-SynthesizeSpeech-Characters", 0.000004],
      ["UY2T3RGQCZBTQBUV", "USE1-ai-SynthesizeSpeechGenerative-Characters", 0],
    ]);
    expect(rows.every((r) => String(r.source_url).endsWith("/us-east-1/index.json"))).toBe(true);
  });

  it("leaves out products and dimensions missing a required field or USD price", async () => {
    const body = JSON.stringify({
      products: {
        COMPLETE: {
          sku: "COMPLETE",
          attributes: { servicename: "Amazon Polly", regionCode: "us-east-1", usagetype: "USE1-Completed" },
        },
        NOREGION: { sku: "NOREGION", attributes: { servicename: "Amazon Polly", usagetype: "USE1-NoRegion" } },
        NOPRICE: {
          sku: "NOPRICE",
          attributes: { servicename: "Amazon Polly", regionCode: "us-east-1", usagetype: "USE1-NoPrice" },
        },
      },
      terms: {
        OnDemand: {
          COMPLETE: {
            T1: {
              priceDimensions: {
                D1: { unit: "Characters", description: "per character", pricePerUnit: { USD: "0.5" } },
                D2: { unit: "Characters", pricePerUnit: { USD: "0.5" } },
              },
            },
          },
          NOPRICE: {
            T1: {
              priceDimensions: {
                D1: { unit: "Characters", description: "no USD price", pricePerUnit: {} },
              },
            },
          },
        },
      },
    });
    const page = { url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonPolly/x/us-east-1/index.json", contentType: "application/json", body };
    const rows = extract({ target: await target("aws-polly"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        service: "Amazon Polly",
        sku: "COMPLETE",
        region: "us-east-1",
        usage_type: "USE1-Completed",
        unit: "Characters",
        description: "per character",
        price_usd: 0.5,
        source_url: page.url,
        seen_date: SEEN,
      },
    ]);
  });
});
