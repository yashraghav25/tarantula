import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/noaa-kp-index.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";

describe("noaa-kp-index extractor", () => {
  it("reads every observation from the fixture", async () => {
    const rows = await validRows("noaa-kp-index", extract, ["page-1.json"]);
    expect(rows).toHaveLength(61);
    expect(rows).toContainEqual({
      observed_at: "2026-12-15T00:00:00",
      kp: 2,
      station_count: 8,
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      observed_at: "2026-12-17T18:00:00",
      kp: 0.33,
      station_count: 6,
      source_url: SOURCE,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      observed_at: "2026-12-22T12:00:00",
      kp: 0.33,
      station_count: 8,
      source_url: SOURCE,
      seen_date: SEEN,
    });
  });

  it("leaves out records missing a field and returns no rows for an empty list", async () => {
    const page = (body: unknown) => ({ url: SOURCE, contentType: "application/json", body: JSON.stringify(body) });
    const rows = extract({
      target: await target("noaa-kp-index"),
      pages: [
        page([
          { time_tag: "2026-12-21T00:00:00", Kp: 1.33, a_running: 5, station_count: 7 },
          { time_tag: "2026-12-21T03:00:00", Kp: 2.33, a_running: 9 },
          { Kp: 1.0, station_count: 8 },
          { time_tag: "2026-12-21T06:00:00", Kp: "1.33", station_count: 7 },
          { time_tag: "2026-12-21T09:00:00", Kp: 1.33, station_count: null },
          { time_tag: "   ", Kp: 1.0, station_count: 8 },
        ]),
        page([]),
      ],
      seenDate: SEEN,
    });
    expect(rows).toEqual([
      {
        observed_at: "2026-12-21T00:00:00",
        kp: 1.33,
        station_count: 7,
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });
});
