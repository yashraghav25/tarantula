import { describe, expect, it } from "vitest";
import { endOfLifeRows } from "../../../src/extractors/shared/endoflife.ts";

const SOURCE = "https://endoflife.date/api/example.json";
const SEEN = "2026-12-22";

describe("endoflife shared extractor", () => {
  it("maps boolean end-of-life values and skips records missing a field", () => {
    const body = JSON.stringify([
      { cycle: "3", releaseDate: "2024-01-01", latest: "3.1.0", eol: true },
      { cycle: "2", releaseDate: "2023-01-01", latest: "2.1.0", eol: false },
      { cycle: "1", releaseDate: "2022-01-01", latest: false, eol: "2024-01-01" },
      { cycle: "0", releaseDate: "", latest: "0.1.0", eol: "2024-01-01" },
      { cycle: "9", releaseDate: "2029-01-01", latest: "9.0.0" },
    ]);
    const rows = endOfLifeRows([{ url: SOURCE, contentType: "application/json", body }], SEEN);
    expect(rows).toEqual([
      { cycle: "3", release_date: "2024-01-01", latest: "3.1.0", end_of_life: "true", source_url: SOURCE, seen_date: SEEN },
      { cycle: "2", release_date: "2023-01-01", latest: "2.1.0", end_of_life: "false", source_url: SOURCE, seen_date: SEEN },
    ]);
  });
});
