import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/aws-rekognition.ts";
import { SEEN, fixturePages, target, validRows } from "./helpers.ts";

const REGION_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRekognition/20260911124504/us-east-1/index.json";

describe("aws-rekognition extractor", () => {
  it("extracts the us-east-1 rows from the fixture and attributes them to the region page", async () => {
    const rows = await validRows("aws-rekognition", extract, ["page-1.json", "page-2.json"]);
    expect(rows).toHaveLength(41);
    expect(new Set(rows.map((row) => row.sku)).size).toBe(18);
    expect(rows.find((row) => row.sku === "UR8H7BWV3NH59UAS")).toEqual({
      service: "Amazon Rekognition",
      sku: "UR8H7BWV3NH59UAS",
      region: "us-east-1",
      usage_type: "USE1-MinsOfArchVideoProcessed",
      unit: "Minutes Processed",
      description: "MinsOfArchVideoProcessed: 0.10 USD per minute of Archived Video processed",
      price_usd: 0.1,
      source_url: REGION_URL,
      seen_date: SEEN,
    });
    const live = rows.find((row) => row.sku === "V3CXUX43EN8JWT4P");
    expect(live).toMatchObject({ usage_type: "USE1-MinsOfLiveVideoProcessed", price_usd: 0.00817 });
    expect(rows.every((row) => row.service === "Amazon Rekognition" && row.region === "us-east-1")).toBe(true);
    expect(rows.every((row) => row.source_url === REGION_URL)).toBe(true);
  });

  it("produces no rows from the region index page alone", async () => {
    const t = await target("aws-rekognition");
    expect(extract({ target: t, pages: fixturePages("aws-rekognition", ["page-1.json"]), seenDate: SEEN })).toEqual([]);
  });

  it("skips incomplete products and unusable price dimensions", async () => {
    const url = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRekognition/x/us-east-1/index.json";
    const body = JSON.stringify({
      products: {
        MISSING_USAGE: { sku: "MISSING_USAGE", attributes: { servicename: "Amazon Rekognition", regionCode: "us-east-1" } },
        KEPT: {
          sku: "KEPT",
          attributes: { servicename: "Amazon Rekognition", regionCode: "us-east-1", usagetype: "USE1-Images" },
        },
      },
      terms: {
        OnDemand: {
          KEPT: {
            T: {
              priceDimensions: {
                PRICED: { unit: "Images", description: "per image", pricePerUnit: { USD: "0.001" } },
                NONNUMERIC: { unit: "Images", description: "bad price", pricePerUnit: { USD: "n/a" } },
                NODESCRIPTION: { unit: "Images", pricePerUnit: { USD: "0.002" } },
              },
            },
          },
        },
      },
    });
    const page = { url, contentType: "application/json", body };
    const rows = extract({ target: await target("aws-rekognition"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        service: "Amazon Rekognition",
        sku: "KEPT",
        region: "us-east-1",
        usage_type: "USE1-Images",
        unit: "Images",
        description: "per image",
        price_usd: 0.001,
        source_url: url,
        seen_date: SEEN,
      },
    ]);
  });
});
