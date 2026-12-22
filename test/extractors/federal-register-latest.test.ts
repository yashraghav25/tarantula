import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/federal-register-latest.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL = "https://www.federalregister.gov/api/v1/documents.json?per_page=50&order=newest";

describe("federal-register-latest extractor", () => {
  it("maps the fixture's documents into valid rows", async () => {
    const rows = await validRows("federal-register-latest", extract, ["page-1.json"]);
    expect(rows).toHaveLength(50);
    expect(rows[0]).toEqual({
      document_number: "2026-26100",
      title: "Removal of Regulations Relating to the Irish Peace Process Cultural Exchange and Training Program",
      type: "Rule",
      publication_date: "2026-12-22",
      document_url:
        "https://www.federalregister.gov/documents/2026/12/22/2026-26100/removal-of-regulations-relating-to-the-irish-peace-process-cultural-exchange-and-training-program",
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      document_number: "2026-26085",
      title: "Home Mortgage Disclosure (Regulation C) Adjustment to Asset-Size Exemption Threshold",
      type: "Rule",
      publication_date: "2026-12-22",
      document_url:
        "https://www.federalregister.gov/documents/2026/12/22/2026-26085/home-mortgage-disclosure-regulation-c-adjustment-to-asset-size-exemption-threshold",
      source_url: URL,
      seen_date: SEEN,
    });
    expect(new Set(rows.map((r) => r.source_url))).toEqual(new Set([URL]));
  });

  it("leaves out a document missing a required field", async () => {
    const body = JSON.stringify({
      results: [
        {
          document_number: "2026-1",
          title: "Complete",
          type: "Notice",
          publication_date: "2026-12-22",
          html_url: "https://www.federalregister.gov/documents/2026/12/22/2026-1/complete",
        },
        { document_number: "2026-2", type: "Notice", publication_date: "2026-12-22", html_url: "https://www.federalregister.gov/d/2026-2" },
        { document_number: "2026-3", title: "No URL", type: "Notice", publication_date: "2026-12-22" },
      ],
    });
    const page = { url: URL, contentType: "application/json", body };
    const rows = extract({ target: await target("federal-register-latest"), pages: [page], seenDate: SEEN });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ document_number: "2026-1", document_url: "https://www.federalregister.gov/documents/2026/12/22/2026-1/complete" });
  });

  it("returns no rows for an empty result list", async () => {
    const page = { url: URL, contentType: "application/json", body: '{"results":[]}' };
    expect(extract({ target: await target("federal-register-latest"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
