import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-nodejs.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/nodejs.json";

describe("endoflife-nodejs extractor", () => {
  it("reads every Node.js cycle from the fixture, keeping boolean end-of-life values", async () => {
    const rows = await validRows("endoflife-nodejs", extract, ["page-1.json"]);
    expect(rows).toHaveLength(26);
    expect(rows[0]).toEqual({
      cycle: "26",
      release_date: "2026-05-05",
      latest: "26.15.1",
      end_of_life: "2029-04-30",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "1",
      release_date: "2015-01-20",
      latest: "1.8.4",
      end_of_life: "true",
      source_url: SOURCE,
      seen_date: SEEN,
    });
  });

  it("drops records that lack a value or have the wrong type", async () => {
    const page = {
      url: SOURCE,
      contentType: "application/json",
      body: JSON.stringify([
        { cycle: "28", releaseDate: "2027-04-20", latest: "28.0.0", eol: false },
        { cycle: "29", releaseDate: "2027-10-19", latest: "29.0.0" },
        { cycle: "30", releaseDate: 2028, latest: "30.0.0", eol: "2031-04-30" },
        { cycle: "31", releaseDate: "2028-10-17", latest: "31.0.0", eol: "2032-04-30" },
      ]),
    };
    const rows = extract({ target: await target("endoflife-nodejs"), pages: [page], seenDate: SEEN });
    expect(rows).toEqual([
      {
        cycle: "28",
        release_date: "2027-04-20",
        latest: "28.0.0",
        end_of_life: "false",
        source_url: SOURCE,
        seen_date: SEEN,
      },
      {
        cycle: "31",
        release_date: "2028-10-17",
        latest: "31.0.0",
        end_of_life: "2032-04-30",
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });
});
