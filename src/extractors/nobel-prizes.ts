/**
 * Nobel Prize API: one row per laureate of each awarded prize, with the English category name,
 * laureate name and motivation. Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const EnglishSchema = z.looseObject({ en: z.string().trim().min(1) });

const PrizeSchema = z.looseObject({
  awardYear: z.string().trim().min(1),
  category: EnglishSchema,
  laureates: z.array(z.unknown()).optional(),
});

const LaureateSchema = z.looseObject({
  knownName: EnglishSchema.optional(),
  fullName: EnglishSchema.optional(),
  orgName: EnglishSchema.optional(),
  motivation: EnglishSchema,
});

const PageSchema = z.looseObject({ nobelPrizes: z.array(z.unknown()) });

interface NameFields {
  knownName?: { en: string } | undefined;
  fullName?: { en: string } | undefined;
  orgName?: { en: string } | undefined;
}

/** The laureate's name in English: an individual's known name, else an organisation's name. */
export function laureateName(laureate: NameFields): string | null {
  return laureate.knownName?.en ?? laureate.orgName?.en ?? laureate.fullName?.en ?? null;
}

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const rawPrize of body.nobelPrizes) {
      const prize = PrizeSchema.safeParse(rawPrize);
      if (!prize.success) continue;
      for (const rawLaureate of prize.data.laureates ?? []) {
        const laureate = LaureateSchema.safeParse(rawLaureate);
        if (!laureate.success) continue;
        const name = laureateName(laureate.data);
        if (name === null) continue;
        rows.push({
          award_year: prize.data.awardYear,
          category: prize.data.category.en,
          laureate: name,
          motivation: laureate.data.motivation.en,
          source_url: page.url,
          seen_date: seenDate,
        });
      }
    }
  }
  return rows;
}
