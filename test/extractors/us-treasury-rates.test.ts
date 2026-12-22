import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/us-treasury-rates.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL =
  "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page%5Bsize%5D=50";

describe("us-treasury-rates extractor", () => {
  it("maps every fixture record into a valid row with a numeric rate", async () => {
    const rows = await validRows("us-treasury-rates", extract, ["page-1.json"]);
    expect(rows).toHaveLength(50);
    expect(rows[0]).toEqual({
      record_date: "2026-11-30",
      security_type: "Marketable",
      security: "Treasury Bills",
      average_rate_percent: 4.101,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows[7]).toMatchObject({
      record_date: "2026-11-30",
      security_type: "Non-marketable",
      security: "Domestic Series",
      average_rate_percent: 7.577,
    });
    expect(rows[49]).toMatchObject({
      record_date: "2026-08-31",
      security_type: "Marketable",
      security: "Treasury Notes",
      average_rate_percent: 3.345,
    });
    expect(rows.every((r) => typeof r.average_rate_percent === "number" && Number.isFinite(r.average_rate_percent))).toBe(true);
  });

  it("leaves out records with a missing field or a non-numeric rate", async () => {
    const body = JSON.stringify({
      data: [
        { record_date: "2026-11-30", security_type_desc: "Marketable", security_desc: "Treasury Bills", avg_interest_rate_amt: "4.101" },
        { record_date: "2026-11-30", security_type_desc: "Marketable", security_desc: "Treasury Notes", avg_interest_rate_amt: "" },
        { record_date: "2026-11-30", security_type_desc: "Marketable", security_desc: "Treasury Bonds", avg_interest_rate_amt: "n/a" },
        { record_date: "2026-11-30", security_type_desc: "Marketable", avg_interest_rate_amt: "3.495" },
        { record_date: "2026-11-30", security_type_desc: "", security_desc: "Treasury Bills", avg_interest_rate_amt: "2.000" },
        { record_date: "not-a-date", security_type_desc: "Marketable", security_desc: "Treasury Bills", avg_interest_rate_amt: "2.000" },
      ],
    });
    const page = { url: URL, contentType: "application/json", body };
    const rows = extract({ target: await target("us-treasury-rates"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        record_date: "2026-11-30",
        security_type: "Marketable",
        security: "Treasury Bills",
        average_rate_percent: 4.101,
        source_url: URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("returns no rows for an empty data list", async () => {
    const page = { url: URL, contentType: "application/json", body: '{"data":[]}' };
    expect(extract({ target: await target("us-treasury-rates"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
