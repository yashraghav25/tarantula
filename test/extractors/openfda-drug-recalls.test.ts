import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/openfda-drug-recalls.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const FEED_URL = "https://api.fda.gov/drug/enforcement.json?sort=report_date:desc&limit=50";

function pageOf(results: unknown[]) {
  return { url: FEED_URL, contentType: "application/json", body: JSON.stringify({ results }) };
}

describe("openfda-drug-recalls extractor", () => {
  it("maps the fixture's drug recall records into valid rows", async () => {
    const rows = await validRows("openfda-drug-recalls", extract, ["page-1.json"]);
    expect(rows).toHaveLength(49);
    expect(rows[0]).toEqual({
      recall_number: "D-0225-2027",
      classification: "Class II",
      status: "Ongoing",
      recalling_firm: "EPM Packaging, Inc.",
      product_description:
        "Cefdinir 300MG, capsules, 20-count bottle (NDC 67296-1216-2), Rx only, Manufactured by: Rising Health LLC, Saddlebrook NJ, 07663; Distributed by: Redpharm Drug, Eden Prairie, MN 55344.",
      report_date: "20261216",
      source_url: FEED_URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual(
      expect.objectContaining({
        recall_number: "D-0213-2027",
        recalling_firm: "EPM Packaging, Inc.",
        report_date: "20261216",
      }),
    );
    expect(rows.every((r) => r.source_url === FEED_URL && r.seen_date === SEEN)).toBe(true);
  });

  it("skips records with missing, blank or non-text fields", async () => {
    const base = {
      recall_number: "D-1000-2027",
      classification: "Class I",
      status: "Ongoing",
      recalling_firm: "Acme Pharma",
      product_description: "Tablets, 30 count",
      report_date: "20261215",
    };
    const rows = extract({
      target: await target("openfda-drug-recalls"),
      pages: [
        pageOf([
          base,
          { ...base, recall_number: "   " },
          { ...base, product_description: "" },
          { ...base, status: 3 },
          { recall_number: "D-1001-2027", classification: "Class II" },
        ]),
      ],
      seenDate: SEEN,
    });
    expect(rows).toEqual([
      {
        recall_number: "D-1000-2027",
        classification: "Class I",
        status: "Ongoing",
        recalling_firm: "Acme Pharma",
        product_description: "Tablets, 30 count",
        report_date: "20261215",
        source_url: FEED_URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("returns no rows for an empty result list", async () => {
    const rows = extract({
      target: await target("openfda-drug-recalls"),
      pages: [pageOf([])],
      seenDate: SEEN,
    });
    expect(rows).toEqual([]);
  });
});
