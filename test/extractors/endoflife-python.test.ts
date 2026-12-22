import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-python.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/python.json";

describe("endoflife-python extractor", () => {
  it("reads every Python cycle from the fixture", async () => {
    const rows = await validRows("endoflife-python", extract, ["page-1.json"]);
    expect(rows).toHaveLength(23);
    expect(rows).toContainEqual({
      cycle: "3.15",
      release_date: "2026-10-09",
      latest: "3.15.3",
      end_of_life: "2031-10-31",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "2.1",
      release_date: "2001-04-17",
      latest: "2.1.3",
      end_of_life: "2002-04-09",
      source_url: SOURCE,
      seen_date: SEEN,
    });
  });

  it("skips records missing a field instead of inventing one", async () => {
    const body = JSON.stringify([
      { cycle: "3.16", releaseDate: "2027-10-01", eol: "2032-10-31", latest: "3.16.0" },
      { cycle: "3.17", releaseDate: "2028-10-01", eol: false, latest: "3.17.0" },
      { cycle: "3.18", releaseDate: "2029-10-01", eol: "2033-10-31", latest: false },
    ]);
    const page = { url: SOURCE, contentType: "application/json", body };
    const rows = extract({ target: await target("endoflife-python"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        cycle: "3.16",
        release_date: "2027-10-01",
        latest: "3.16.0",
        end_of_life: "2032-10-31",
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });
});
