import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-nodejs.ts";
import { SEEN, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/nodejs.json";

describe("endoflife-nodejs extractor", () => {
  it("reads every Node.js cycle from the fixture", async () => {
    const rows = await validRows("endoflife-nodejs", extract, ["page-1.json"]);
    expect(rows).toHaveLength(26);
    expect(rows).toContainEqual({
      cycle: "26",
      release_date: "2026-05-05",
      latest: "26.15.1",
      end_of_life: "2029-04-30",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "3",
      release_date: "2015-08-04",
      latest: "3.3.1",
      end_of_life: "true",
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
});
