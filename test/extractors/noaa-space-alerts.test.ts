import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/noaa-space-alerts.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE = "https://services.swpc.noaa.gov/products/alerts.json";

describe("noaa-space-alerts extractor", () => {
  it("reads every alert from the fixture", async () => {
    const rows = await validRows("noaa-space-alerts", extract, ["page-1.json"]);
    expect(rows).toHaveLength(42);
    expect(rows[0]).toMatchObject({
      product_id: "A20F",
      issued_at: "2026-12-22 05:38:54.130",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(String(rows[0]?.message)).toContain("Space Weather Message Code: WATA20");
    expect(rows[1]).toMatchObject({ product_id: "K04W", issued_at: "2026-12-20 23:57:14.543" });
    expect(rows[rows.length - 1]?.issued_at).toBe("2026-11-24 14:19:26.753");
    expect(new Set(rows.map((r) => r.source_url))).toEqual(new Set([SOURCE]));
  });

  it("leaves out records missing a field and returns no rows for an empty list", async () => {
    const page = (body: unknown) => ({ url: SOURCE, contentType: "application/json", body: JSON.stringify(body) });
    const rows = extract({
      target: await target("noaa-space-alerts"),
      pages: [
        page([
          { product_id: "K04W", issue_datetime: "2026-12-20 23:57:14.543", message: "WARNING: Geomagnetic K-index of 4 expected" },
          { product_id: "K04W", issue_datetime: "2026-12-20 23:56:10.083" },
          { issue_datetime: "2026-12-20 23:51:31.303", message: "missing product" },
          { product_id: "  ", issue_datetime: "2026-12-20 23:51:31.280", message: "blank product" },
          { product_id: "K04W", issue_datetime: 20261220, message: "numeric time" },
          { product_id: "K04W", issue_datetime: "2026-12-20 23:51:31.277", message: null },
        ]),
        page([]),
      ],
      seenDate: SEEN,
    });
    expect(rows).toEqual([
      {
        product_id: "K04W",
        issued_at: "2026-12-20 23:57:14.543",
        message: "WARNING: Geomagnetic K-index of 4 expected",
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });
});
