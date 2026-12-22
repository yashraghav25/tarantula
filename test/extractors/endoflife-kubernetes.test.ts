import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-kubernetes.ts";
import { SEEN, validRows } from "./helpers.ts";

const KUBERNETES_API = "https://endoflife.date/api/kubernetes.json";

describe("Kubernetes endoflife.date records", () => {
  it("maps Kubernetes cycles from the saved API response", async () => {
    const rows = await validRows("endoflife-kubernetes", extract, ["page-1.json"]);
    expect(rows).toHaveLength(37);

    const expected = [
      ["1.38", "2026-12-16", "1.38.0", "2028-02-28"],
      ["1.28", "2023-08-15", "1.28.15", "2024-10-22"],
      ["1.2", "2016-03-16", "1.2.7", "2016-10-23"],
    ];
    for (const [cycle, releaseDate, latest, endOfLife] of expected) {
      const row = rows.find((candidate) => candidate.cycle === cycle);
      expect(row).toMatchObject({ release_date: releaseDate, latest, end_of_life: endOfLife });
    }
    expect(rows.every((row) => row.source_url === KUBERNETES_API && row.seen_date === SEEN)).toBe(true);
  });
});
