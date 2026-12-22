import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-postgresql.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const ENDPOINT = "https://endoflife.date/api/postgresql.json";

describe("endoflife-postgresql", () => {
  it("extracts the dated PostgreSQL cycles from the saved API response", async () => {
    const rows = await validRows("endoflife-postgresql", extract, ["page-1.json"]);
    expect(rows).toHaveLength(30);
    expect(new Set(rows.map((r) => r.source_url))).toEqual(new Set([ENDPOINT]));
    expect(rows.find((r) => r.cycle === "19")).toEqual({
      cycle: "19",
      release_date: "2026-11-19",
      latest: "19.0",
      end_of_life: "2031-11-19",
      source_url: ENDPOINT,
      seen_date: SEEN,
    });
    const old = rows.find((r) => r.cycle === "9.6");
    expect(old?.latest).toBe("9.6.24");
    expect(old?.end_of_life).toBe("2021-11-11");
  });

  it("omits cycles whose fields are missing or not valid dates", async () => {
    const records = [
      { cycle: "99", releaseDate: "2030-01-02", eol: "2035-01-02", latest: "99.1" },
      { cycle: "98", releaseDate: "2028-01-02", eol: false, latest: "98.0" },
      { cycle: "97", releaseDate: "2027-01-02", eol: "2032-01-02", latest: null },
      { cycle: "96", releaseDate: "2026-01-02", latest: "96.0" },
    ];
    const kept = extract({
      target: await target("endoflife-postgresql"),
      pages: [{ url: ENDPOINT, contentType: "application/json", body: JSON.stringify(records) }],
      seenDate: SEEN,
    });
    expect(kept).toEqual([
      {
        cycle: "99",
        release_date: "2030-01-02",
        latest: "99.1",
        end_of_life: "2035-01-02",
        source_url: ENDPOINT,
        seen_date: SEEN,
      },
    ]);
  });
});
