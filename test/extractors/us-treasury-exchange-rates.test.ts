import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/us-treasury-exchange-rates.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL =
  "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/rates_of_exchange?sort=-record_date&page%5Bsize%5D=100";

describe("us-treasury-exchange-rates extractor", () => {
  it("emits a numeric row for every record in the fixture", async () => {
    const rows = await validRows("us-treasury-exchange-rates", extract, ["page-1.json"]);
    expect(rows).toHaveLength(100);
    expect(rows[0]).toEqual({
      record_date: "2026-09-30",
      country: "Afghanistan",
      currency: "Afghani",
      exchange_rate: 65.15,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      record_date: "2026-09-30",
      country: "Antigua & Barbuda",
      currency: "East Caribbean Dollar",
      exchange_rate: 2.7,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      record_date: "2026-09-30",
      country: "Micronesia",
      currency: "U.S. Dollar",
      exchange_rate: 1,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows.every((r) => r.source_url === URL && typeof r.exchange_rate === "number" && Number.isFinite(r.exchange_rate))).toBe(true);
  });

  it("drops incomplete or unparseable records rather than guessing", async () => {
    const body = JSON.stringify({
      data: [
        { record_date: "2026-09-30", country: "Albania", currency: "Lek", exchange_rate: "80.75" },
        { record_date: "2026-09-30", country: "Algeria", currency: "Dinar", exchange_rate: "" },
        { record_date: "2026-09-30", country: "Angola", currency: "Kwanza", exchange_rate: "n/a" },
        { record_date: "2026-09-30", country: "Armenia", exchange_rate: "360.0" },
        { record_date: "2026-09-30", country: "Australia", currency: "", exchange_rate: "1.435" },
        { record_date: "2026-09-30", country: "", currency: "Dollar", exchange_rate: "1.0" },
        { record_date: "bad-date", country: "Bahamas", currency: "Dollar", exchange_rate: "1.0" },
      ],
    });
    const page = { url: URL, contentType: "application/json", body };
    const rows = extract({ target: await target("us-treasury-exchange-rates"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        record_date: "2026-09-30",
        country: "Albania",
        currency: "Lek",
        exchange_rate: 80.75,
        source_url: URL,
        seen_date: SEEN,
      },
    ]);
  });

  it("returns nothing when the data list is empty", async () => {
    const page = { url: URL, contentType: "application/json", body: '{"data":[]}' };
    expect(extract({ target: await target("us-treasury-exchange-rates"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
