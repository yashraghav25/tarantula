import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-postgresql.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/postgresql.json";

describe("endoflife-postgresql extractor", () => {
  it("reads every dated PostgreSQL cycle from the fixture", async () => {
    const rows = await validRows("endoflife-postgresql", extract, ["page-1.json"]);
    expect(rows).toHaveLength(30);
    expect(rows).toContainEqual({
      cycle: "19",
      release_date: "2026-11-19",
      latest: "19.0",
      end_of_life: "2031-11-19",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "9.6",
      release_date: "2016-09-29",
      latest: "9.6.24",
      end_of_life: "2021-11-11",
      source_url: SOURCE,
      seen_date: SEEN,
    });
  });

  it("skips records missing a field instead of inventing one", async () => {
    const body = JSON.stringify([
      { cycle: "20", releaseDate: "2027-10-01", eol: "2032-11-11", latest: "20.1" },
      { cycle: "6.2", releaseDate: "1997-10-02", eol: true, latest: "6.2.1" },
      { cycle: "6.1", releaseDate: "1997-06-08", eol: "2003-06-08", latest: false },
      { cycle: "6.0", releaseDate: "1997-01-29", eol: "2002-01-29" },
    ]);
    const page = { url: SOURCE, contentType: "application/json", body };
    const rows = extract({ target: await target("endoflife-postgresql"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        cycle: "20",
        release_date: "2027-10-01",
        latest: "20.1",
        end_of_life: "2032-11-11",
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });
});
