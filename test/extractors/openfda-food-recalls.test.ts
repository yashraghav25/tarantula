import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/openfda-food-recalls.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const FEED_URL = "https://api.fda.gov/food/enforcement.json?sort=report_date:desc&limit=50";

describe("openfda-food-recalls extractor", () => {
  it("turns the fixture's recall records into valid rows", async () => {
    const rows = await validRows("openfda-food-recalls", extract, ["page-1.json"]);
    expect(rows).toHaveLength(49);
    expect(rows[0]).toEqual({
      recall_number: "H-0264-2027",
      classification: "Class II",
      status: "Completed",
      recalling_firm: "Joonsung Trading, Inc.",
      product_description:
        "Yakiniku Marinade Sauce packaged in 1-gal jugs, keep refrigerated.  Affected label declares Ingredient: Sugar, Black Pepper, Garlic Powder, Soy Sauce, Hondash. Contains Milk and Tuna.",
      report_date: "20261216",
      source_url: FEED_URL,
      seen_date: SEEN,
    });
    expect(rows.some((r) => r.recall_number === "H-0272-2027")).toBe(true);
    expect(new Set(rows.map((r) => r.source_url))).toEqual(new Set([FEED_URL]));
  });

  it("skips records whose fields are missing or blank", async () => {
    const complete = {
      recall_number: "H-0001-2027",
      classification: "Class I",
      status: "Ongoing",
      recalling_firm: "Example Foods",
      product_description: "Bagged salad",
      report_date: "20261210",
      city: "Portland",
    };
    const body = JSON.stringify({
      results: [
        complete,
        { ...complete, recall_number: "  " },
        { ...complete, recalling_firm: "" },
        { classification: "Class II", status: "Completed", product_description: "Missing number", report_date: "20261210" },
        { ...complete, report_date: 20261210 },
      ],
    });
    const page = { url: FEED_URL, contentType: "application/json", body };
    const rows = extract({ target: await target("openfda-food-recalls"), pages: [page], seenDate: SEEN });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      recall_number: "H-0001-2027",
      classification: "Class I",
      status: "Ongoing",
      recalling_firm: "Example Foods",
      product_description: "Bagged salad",
      report_date: "20261210",
      source_url: FEED_URL,
      seen_date: SEEN,
    });
  });

  it("returns no rows when the result list is empty", async () => {
    const page = { url: FEED_URL, contentType: "application/json", body: '{"results":[]}' };
    expect(extract({ target: await target("openfda-food-recalls"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
