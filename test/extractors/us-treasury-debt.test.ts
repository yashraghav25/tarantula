import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/us-treasury-debt.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL =
  "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=30";

describe("us-treasury-debt extractor", () => {
  it("maps every fixture record into a valid row with a numeric total", async () => {
    const rows = await validRows("us-treasury-debt", extract, ["page-1.json"]);
    expect(rows).toHaveLength(30);
    expect(rows[0]).toEqual({
      record_date: "2026-12-18",
      total_debt_usd: 40858694366824.34,
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows[29]).toMatchObject({ record_date: "2026-11-05", total_debt_usd: 40556120784983.65, source_url: URL });
    expect(rows.every((r) => typeof r.total_debt_usd === "number" && Number.isFinite(r.total_debt_usd))).toBe(true);
  });

  it("leaves out records with a missing or non-numeric debt amount", async () => {
    const body = JSON.stringify({
      data: [
        { record_date: "2026-12-18", tot_pub_debt_out_amt: "100.50" },
        { record_date: "2026-12-17", tot_pub_debt_out_amt: "" },
        { record_date: "2026-12-16", tot_pub_debt_out_amt: "not-a-number" },
        { record_date: "2026-12-15" },
        { record_date: "not-a-date", tot_pub_debt_out_amt: "2.00" },
      ],
    });
    const page = { url: URL, contentType: "application/json", body };
    const rows = extract({ target: await target("us-treasury-debt"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      { record_date: "2026-12-18", total_debt_usd: 100.5, source_url: URL, seen_date: SEEN },
    ]);
  });

  it("returns no rows for an empty data list", async () => {
    const page = { url: URL, contentType: "application/json", body: '{"data":[]}' };
    expect(extract({ target: await target("us-treasury-debt"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
