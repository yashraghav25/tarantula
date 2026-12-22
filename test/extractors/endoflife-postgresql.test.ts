import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-postgresql.ts";
import { SEEN, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/postgresql.json";

describe("endoflife-postgresql extractor", () => {
  it("reads every PostgreSQL cycle from the fixture", async () => {
    const rows = await validRows("endoflife-postgresql", extract, ["page-1.json"]);
    expect(rows).toHaveLength(33);
    expect(rows).toContainEqual({
      cycle: "19",
      release_date: "2026-11-19",
      latest: "19.0",
      end_of_life: "2031-11-19",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "6.2",
      release_date: "1997-10-02",
      latest: "6.2.1",
      end_of_life: "true",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "6.0",
      release_date: "1997-01-29",
      latest: "6.0",
      end_of_life: "true",
      source_url: SOURCE,
      seen_date: SEEN,
    });
  });
});
