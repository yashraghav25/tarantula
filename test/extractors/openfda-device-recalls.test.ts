import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/openfda-device-recalls.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const FEED_URL = "https://api.fda.gov/device/enforcement.json?sort=report_date:desc&limit=50";

describe("openfda-device-recalls extractor", () => {
  it("extracts every device recall in the fixture as a complete row", async () => {
    const rows = await validRows("openfda-device-recalls", extract, ["page-1.json"]);
    expect(rows).toHaveLength(50);
    expect(rows[0]).toEqual({
      recall_number: "Z-0635-2027",
      classification: "Class II",
      status: "Ongoing",
      recalling_firm: "Integra LifeSciences Corp. (NeuroSciences)",
      product_description:
        "Generic Name: Braided Polyglycolic Acid Polymers - PGA Sutures 3/8 Circle Reverse Cut;  Model/Catalog Number: 62513;  Software Version: N/A;  Product Description: IntegraÂ¿ MiltexÂ¿ PGA suture is a synthetic absorbable braided sterile, surgical suture composed of homopolymers of glycolide (100%). PGA sutures are dyed with D&C violet # 2 and coated. PGA sutures are also available un-dyed (white). PGA meets all requirements established by the United States Pharmacopeia (USP) for Synthetic Absorbable Surgical Sutures.  Component: N/A",
      report_date: "20261216",
      source_url: FEED_URL,
      seen_date: SEEN,
    });
    expect(rows.some((r) => r.recall_number === "Z-0642-2027" && r.recalling_firm === "IsoTis OrthoBiologics, Inc.")).toBe(true);
    expect(rows.every((r) => r.source_url === FEED_URL && r.seen_date === SEEN)).toBe(true);
  });

  it("omits records lacking any required field", async () => {
    const good = {
      recall_number: "Z-0001-2027",
      classification: "Class I",
      status: "Ongoing",
      recalling_firm: "Example Devices",
      product_description: "Infusion pump, model X",
      report_date: "20261214",
      event_id: "100001",
    };
    const body = JSON.stringify({
      results: [
        { ...good, product_description: "   " },
        good,
        { ...good, report_date: 20261214 },
        { ...good, recalling_firm: undefined },
      ],
    });
    const rows = extract({
      target: await target("openfda-device-recalls"),
      pages: [{ url: FEED_URL, contentType: "application/json", body }],
      seenDate: SEEN,
    });
    expect(rows).toEqual([
      {
        recall_number: "Z-0001-2027",
        classification: "Class I",
        status: "Ongoing",
        recalling_firm: "Example Devices",
        product_description: "Infusion pump, model X",
        report_date: "20261214",
        source_url: FEED_URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("yields no rows when the API returns an empty results array", async () => {
    const rows = extract({
      target: await target("openfda-device-recalls"),
      pages: [{ url: FEED_URL, contentType: "application/json", body: '{"results":[]}' }],
      seenDate: SEEN,
    });
    expect(rows).toEqual([]);
  });
});
