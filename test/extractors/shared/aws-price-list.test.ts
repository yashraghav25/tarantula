import { describe, expect, it } from "vitest";
import { offerProducts, onDemandDimensions, usdPerUnit, type Offer } from "../../../src/extractors/shared/aws-price-list.ts";

const page = (url: string, body: unknown) => ({ url, contentType: "application/json", body: JSON.stringify(body) });
const dimension = (unit: string, usd?: string) => ({ unit, pricePerUnit: usd === undefined ? {} : { USD: usd } });

const offer = {
  products: {
    A: { sku: "A", productFamily: "Speech", attributes: { usagetype: "USE1-SynthesizeSpeech" } },
    B: { sku: "B", attributes: { usagetype: "USE1-Other" } },
    broken: { attributes: {} },
  },
  terms: {
    OnDemand: {
      A: { "A.T1": { priceDimensions: { "A.T1.D1": dimension("Characters", "0.000004"), "A.T1.D2": dimension("Characters", "0") } } },
    },
  },
};

describe("AWS Price List offer files", () => {
  it("lists each product of each offer page with its on-demand dimensions, skipping the index and products without a SKU", () => {
    const index = page("https://pricing.example/region_index.json", { regions: { "us-east-1": { currentVersionUrl: "/x" } } });
    const products = offerProducts([index, page("https://pricing.example/us-east-1/index.json", offer)]);

    expect(products.map((p) => [p.sku, p.productFamily, p.dimensions.length, p.sourceUrl])).toEqual([
      ["A", "Speech", 2, "https://pricing.example/us-east-1/index.json"],
      ["B", undefined, 0, "https://pricing.example/us-east-1/index.json"],
    ]);
    expect(products[0]?.attributes).toEqual({ usagetype: "USE1-SynthesizeSpeech" });
  });

  it("finds a SKU's on-demand dimensions across its terms, and none for a SKU without terms", () => {
    const parsed = offer as unknown as Offer;
    expect(onDemandDimensions(parsed, "A").map((d) => d.pricePerUnit.USD)).toEqual(["0.000004", "0"]);
    expect(onDemandDimensions(parsed, "B")).toEqual([]);
    expect(onDemandDimensions({ products: {}, terms: {} }, "A")).toEqual([]);
  });

  it("reads a USD price per unit, and never invents one", () => {
    expect(usdPerUnit(dimension("Hrs", "0.0000166667"))).toBe(0.0000166667);
    expect(usdPerUnit(dimension("Hrs", "0"))).toBe(0);
    expect(usdPerUnit(dimension("Hrs"))).toBeNull();
    expect(usdPerUnit(dimension("Hrs", ""))).toBeNull();
    expect(usdPerUnit(dimension("Hrs", "n/a"))).toBeNull();
  });
});
