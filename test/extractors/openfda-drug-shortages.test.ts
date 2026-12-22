import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/openfda-drug-shortages.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const FEED_URL = "https://api.fda.gov/drug/shortages.json?limit=50";

function pageOf(results: unknown[]) {
  return { url: FEED_URL, contentType: "application/json", body: JSON.stringify({ results }) };
}

describe("openfda-drug-shortages extractor", () => {
  it("maps the fixture's shortage records into valid rows", async () => {
    const rows = await validRows("openfda-drug-shortages", extract, ["page-1.json"]);
    expect(rows).toHaveLength(50);
    expect(rows[0]).toEqual({
      package_ndc: "42858-167-01",
      generic_name: "Lisdexamfetamine Dimesylate Capsule",
      status: "Current",
      initial_posting_date: "01/11/2024",
      source_url: FEED_URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual(
      expect.objectContaining({
        package_ndc: "0781-3476-95",
        generic_name: "Fondaparinux Sodium Injection",
        status: "To Be Discontinued",
        initial_posting_date: "12/17/2026",
      }),
    );
    expect(rows.every((r) => r.source_url === FEED_URL && r.seen_date === SEEN)).toBe(true);
  });

  it("skips records with missing, blank or non-text fields", async () => {
    const base = {
      package_ndc: "0000-0000-00",
      generic_name: "Sample Injection",
      status: "Current",
      initial_posting_date: "01/02/2024",
    };
    const rows = extract({
      target: await target("openfda-drug-shortages"),
      pages: [
        pageOf([
          base,
          { ...base, package_ndc: "   " },
          { ...base, generic_name: "" },
          { ...base, status: 3 },
          { package_ndc: "0000-0000-01", generic_name: "Other Tablets" },
        ]),
      ],
      seenDate: SEEN,
    });
    expect(rows).toEqual([{ ...base, source_url: FEED_URL, seen_date: SEEN }]);
  });

  it("returns no rows for an empty result list", async () => {
    const rows = extract({
      target: await target("openfda-drug-shortages"),
      pages: [pageOf([])],
      seenDate: SEEN,
    });
    expect(rows).toEqual([]);
  });
});
