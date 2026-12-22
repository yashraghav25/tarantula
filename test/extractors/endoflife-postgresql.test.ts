import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-postgresql.ts";
import { SEEN, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/postgresql.json";

function expectedRow(cycle: string, releaseDate: string, latest: string, endOfLife: string) {
  return { cycle, release_date: releaseDate, latest, end_of_life: endOfLife, source_url: SOURCE, seen_date: SEEN };
}

describe("PostgreSQL endoflife records", () => {
  it("keeps each cycle's dates and turns boolean eol markers into text", async () => {
    const rows = await validRows("endoflife-postgresql", extract, ["page-1.json"]);
    expect(rows).toHaveLength(33);
    const byCycle = new Map(rows.map((r) => [r.cycle, r]));
    expect(byCycle.get("19")).toEqual(expectedRow("19", "2026-11-19", "19.0", "2031-11-19"));
    expect(byCycle.get("6.2")).toEqual(expectedRow("6.2", "1997-10-02", "6.2.1", "true"));
    expect(byCycle.get("6.0")).toEqual(expectedRow("6.0", "1997-01-29", "6.0", "true"));
  });
});
