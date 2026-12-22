import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-translate.ts";
import { SEEN, fixturePages, target, validRows } from "./helpers.ts";

const REGION_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/translate/20260911124646/us-east-1/index.json";

describe("aws-translate extractor", () => {
  it("reads every product's on-demand dimension from the region file and ignores the region index", async () => {
    const rows = await validRows("aws-translate", extract, ["page-1.json", "page-2.json"]);
    expect(rows.map((r) => [r.sku, r.usage_type, r.unit, r.price_usd])).toEqual([
      ["D26MAGTVNQQDECAQ", "USE1-TextTranslationJob", "Character", 0.000015],
      ["HKPD68QYBZC42XKJ", "USE1-TranslateDocument", "Character", 0.000015],
      ["V3YZ2MUYK8E672RC", "USE1-TranslateText", "Character", 0.000015],
      ["8598UBQWTQ6UVN3S", "USE1-ActiveCustomTranslationJob", "Character", 0.00006],
      ["D4RQZ2PPJSGXFMN2", "USE1-TranslateDocument-Office", "Character", 0.00003],
    ]);
    expect(rows[2]).toEqual({
      service: "Amazon Translate",
      sku: "V3YZ2MUYK8E672RC",
      region: "us-east-1",
      usage_type: "USE1-TranslateText",
      unit: "Character",
      description: "Processed translation request in US East (N. Virginia)",
      price_usd: 0.000015,
      source_url: REGION_URL,
      seen_date: SEEN,
    });
    expect(rows.every((r) => r.source_url === REGION_URL)).toBe(true);
  });

  it("returns nothing for the region index alone", async () => {
    const t = await target("aws-translate");
    const pages = fixturePages("aws-translate", ["page-1.json"]);
    expect(extract({ target: t, pages, seenDate: SEEN })).toEqual([]);
  });

  it("drops a product without a region and a dimension without a USD price or unit", async () => {
    const body = JSON.stringify({
      products: {
        NOREGION: { sku: "NOREGION", attributes: { servicename: "Amazon Translate", usagetype: "USE1-X" } },
        PARTIAL: {
          sku: "PARTIAL",
          attributes: { servicecode: "translate", regionCode: "us-east-1", usagetype: "USE1-Partial" },
        },
      },
      terms: {
        OnDemand: {
          PARTIAL: {
            T: {
              priceDimensions: {
                GOOD: { unit: "Character", description: "kept", pricePerUnit: { USD: "0.00002" } },
                NOUSD: { unit: "Character", description: "no price", pricePerUnit: { USD: "" } },
                NOUNIT: { unit: "   ", description: "blank unit", pricePerUnit: { USD: "1" } },
              },
            },
          },
        },
      },
    });
    const page = { url: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/translate/20260911124646/us-east-1/index.json", contentType: "application/json", body };
    const t = await target("aws-translate");
    const rows = extract({ target: t, pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        service: "translate",
        sku: "PARTIAL",
        region: "us-east-1",
        usage_type: "USE1-Partial",
        unit: "Character",
        description: "kept",
        price_usd: 0.00002,
        source_url: page.url,
        seen_date: SEEN,
      },
    ]);
  });
});
