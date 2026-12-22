import { describe, expect, it } from "vitest";
import { z } from "zod";
import { extractSwpcRows } from "../../../src/extractors/shared/swpc.ts";

const ItemSchema = z.looseObject({ value: z.number().finite() });

describe("swpc shared helper", () => {
  it("maps valid items from every page and skips invalid ones", () => {
    const pages = [
      { url: "https://example.test/a", contentType: "application/json", body: JSON.stringify([{ value: 1 }, { value: "x" }]) },
      { url: "https://example.test/b", contentType: "application/json", body: JSON.stringify([{ value: 2 }]) },
    ];
    const rows = extractSwpcRows({ target: {} as never, pages, seenDate: "2026-12-22" }, ItemSchema, ({ value }, source_url, seen_date) => ({
      value,
      source_url,
      seen_date,
    }));
    expect(rows).toEqual([
      { value: 1, source_url: "https://example.test/a", seen_date: "2026-12-22" },
      { value: 2, source_url: "https://example.test/b", seen_date: "2026-12-22" },
    ]);
  });
});
