import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/endoflife-kubernetes.ts";
import { SEEN, validRows } from "./helpers.ts";

const SOURCE = "https://endoflife.date/api/kubernetes.json";

describe("endoflife-kubernetes extractor", () => {
  it("reads every Kubernetes cycle from the fixture", async () => {
    const rows = await validRows("endoflife-kubernetes", extract, ["page-1.json"]);
    expect(rows).toHaveLength(37);
    expect(rows).toContainEqual({
      cycle: "1.38",
      release_date: "2026-12-16",
      latest: "1.38.0",
      end_of_life: "2028-02-28",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "1.28",
      release_date: "2023-08-15",
      latest: "1.28.15",
      end_of_life: "2024-10-22",
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      cycle: "1.2",
      release_date: "2016-03-16",
      latest: "1.2.7",
      end_of_life: "2016-10-23",
      source_url: SOURCE,
      seen_date: SEEN,
    });
  });
});
