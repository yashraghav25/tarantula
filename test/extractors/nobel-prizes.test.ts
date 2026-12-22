import { describe, expect, it } from "vitest";
import { extract, laureateName } from "../../src/extractors/nobel-prizes.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const SOURCE_URL = "https://api.nobelprize.org/2.1/nobelPrizes?limit=50&sort=desc";

describe("nobel-prizes extractor", () => {
  it("emits one valid row per laureate in the fixture", async () => {
    const rows = await validRows("nobel-prizes", extract, ["page-1.json"]);
    expect(rows).toHaveLength(105);
    expect(new Set(rows.map((r) => r.source_url))).toEqual(new Set([SOURCE_URL]));
    expect(new Set(rows.map((r) => r.seen_date))).toEqual(new Set([SEEN]));
    expect(rows).toContainEqual({
      award_year: "2026",
      category: "Physiology or Medicine",
      laureate: "Karl Deisseroth",
      motivation: "for their discoveries concerning light-gated ion channels and optogenetics",
      source_url: SOURCE_URL,
      seen_date: SEEN,
    });
  });

  it("uses the organisation name when a laureate has no known name", async () => {
    const rows = await validRows("nobel-prizes", extract, ["page-1.json"]);
    expect(rows).toContainEqual({
      award_year: "2020",
      category: "Peace",
      laureate: "World Food Programme",
      motivation:
        "for its efforts to combat hunger, for its contribution to bettering conditions for peace in conflict-affected areas and for acting as a driving force in efforts to prevent the use of hunger as a weapon of war and conflict",
      source_url: SOURCE_URL,
      seen_date: SEEN,
    });
  });

  it("prefers the known name over the full name and falls back to it", () => {
    expect(laureateName({ knownName: { en: "Navi Pillay" }, fullName: { en: "Navanethem Pillay" } })).toBe("Navi Pillay");
    expect(laureateName({ orgName: { en: "Nihon Hidankyo" }, fullName: { en: "ignored" } })).toBe("Nihon Hidankyo");
    expect(laureateName({ fullName: { en: "Only Full" } })).toBe("Only Full");
    expect(laureateName({})).toBeNull();
  });

  it("leaves out laureates missing a name, motivation or category", async () => {
    const page = {
      url: SOURCE_URL,
      contentType: "application/json",
      body: JSON.stringify({
        nobelPrizes: [
          {
            awardYear: "2026",
            category: { en: "Physics" },
            laureates: [
              { knownName: { en: "Kept" }, motivation: { en: "for keeping" } },
              { knownName: { en: "No Motivation" }, motivation: { se: "utan engelska" } },
              { motivation: { en: "no name" } },
            ],
          },
          { awardYear: "2026", laureates: [{ knownName: { en: "No Category" }, motivation: { en: "x" } }] },
        ],
      }),
    };
    expect(extract({ target: await target("nobel-prizes"), pages: [page], seenDate: SEEN })).toEqual([
      { award_year: "2026", category: "Physics", laureate: "Kept", motivation: "for keeping", source_url: SOURCE_URL, seen_date: SEEN },
    ]);
  });

  it("returns no rows for an empty page", async () => {
    const page = { url: SOURCE_URL, contentType: null, body: '{"nobelPrizes":[]}' };
    expect(extract({ target: await target("nobel-prizes"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
