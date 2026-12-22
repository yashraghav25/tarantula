import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/noaa-solar-wind.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE = "https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json";

describe("noaa-solar-wind extractor", () => {
  it("reads the solar wind observation from the fixture", async () => {
    const rows = await validRows("noaa-solar-wind", extract, ["page-1.json"]);
    expect(rows).toEqual([
      {
        observed_at: "2026-12-22T17:40:00Z",
        speed_km_s: 310,
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });

  it("drops malformed observations and empty pages", async () => {
    const page = (body: unknown) => ({ url: SOURCE, contentType: "application/json", body: JSON.stringify(body) });
    const rows = extract({
      target: await target("noaa-solar-wind"),
      pages: [
        page([
          { time_tag: "2026-12-22T18:00:00Z", proton_speed: 425.5 },
          { time_tag: "2026-12-22T18:10:00Z", proton_speed: "425" },
          { time_tag: "2026-12-22T18:20:00Z" },
          { time_tag: "", proton_speed: 300 },
        ]),
        page([]),
      ],
      seenDate: SEEN,
    });
    expect(rows).toEqual([
      {
        observed_at: "2026-12-22T18:00:00Z",
        speed_km_s: 425.5,
        source_url: SOURCE,
        seen_date: SEEN,
      },
    ]);
  });
});
