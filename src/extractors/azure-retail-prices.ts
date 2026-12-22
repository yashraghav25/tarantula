/**
 * Azure Retail Prices API, Foundry Models: one row per model and region with both an input and an
 * output price per 1M tokens. Pages come from the Keeper (it follows `NextPageLink`); this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const ItemSchema = z.looseObject({
  currencyCode: z.string(),
  retailPrice: z.number(),
  armRegionName: z.string(),
  meterName: z.string(),
  productName: z.string(),
  unitOfMeasure: z.string(),
  type: z.string(),
  tierMinimumUnits: z.number(),
});
const PageSchema = z.looseObject({ Items: z.array(z.unknown()) });
type Item = z.infer<typeof ItemSchema>;

const UNIT_TO_PER_1M: Readonly<Record<string, number>> = { "1M": 1, "1K": 1000 };
const INPUT_WORDS = new Set(["inp", "input", "inpt"]);
const OUTPUT_WORDS = new Set(["opt", "output", "outp", "out"]);
/** Meters that are not plain text tokens: cached, cache writes, batch, images, audio, fine-tuning. */
const SKIP_WORDS = new Set(["cd", "cchd", "cache", "cached", "wr", "batch", "img", "image", "aud", "audio", "ft", "finetuned", "pp"]);

type Side = "input" | "output";

/**
 * The meter name without a trailing "1M Tokens" or "Tokens" (any case) and the whitespace before it.
 * A suffix check and trimEnd, not a regular expression: meter names come from an untrusted API.
 */
export function stripUnitSuffix(meterName: string): string {
  const lower = meterName.toLowerCase();
  for (const suffix of ["1m tokens", "tokens"]) {
    if (lower.endsWith(suffix)) return meterName.slice(0, meterName.length - suffix.length).trimEnd();
  }
  return meterName;
}

/** The meter's side and the model key left after removing the side word and the unit suffix. */
export function parseMeter(meterName: string): { side: Side; key: string } | null {
  const words = stripUnitSuffix(meterName).split(/[\s-]+/).filter((w) => w !== "");
  if (words.some((w) => SKIP_WORDS.has(w.toLowerCase()))) return null;
  const sideIndex = words.findIndex((w) => INPUT_WORDS.has(w.toLowerCase()) || OUTPUT_WORDS.has(w.toLowerCase()));
  if (sideIndex === -1) return null;
  const side: Side = INPUT_WORDS.has((words[sideIndex] ?? "").toLowerCase()) ? "input" : "output";
  const key = words.filter((_, i) => i !== sideIndex).join(" ");
  return key === "" ? null : { side, key };
}

type Half = { provider: string; model: string; region: string; source_url: string; input?: number; output?: number };

function usable(item: Item): number | null {
  const factor = UNIT_TO_PER_1M[item.unitOfMeasure];
  if (factor === undefined || item.currencyCode !== "USD" || item.type !== "Consumption" || item.tierMinimumUnits !== 0) return null;
  return Math.round(item.retailPrice * factor * 1e6) / 1e6;
}

function collect(halves: Map<string, Half>, raw: unknown, sourceUrl: string): void {
  const parsed = ItemSchema.safeParse(raw);
  if (!parsed.success) return;
  const item = parsed.data;
  const price = usable(item);
  const meter = parseMeter(item.meterName);
  if (price === null || meter === null) return;
  const id = `${item.productName}|${meter.key}|${item.armRegionName}`;
  const half = halves.get(id) ?? { provider: item.productName, model: meter.key, region: item.armRegionName, source_url: sourceUrl };
  half[meter.side] ??= price;
  halves.set(id, half);
}

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const halves = new Map<string, Half>();
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const item of body.Items) collect(halves, item, page.url);
  }
  return [...halves.values()]
    .filter((h) => h.input !== undefined && h.output !== undefined)
    .map((h) => ({
      provider: h.provider,
      model: h.model,
      region: h.region,
      input_usd_per_1m: h.input,
      output_usd_per_1m: h.output,
      source_url: h.source_url,
      seen_date: seenDate,
    }));
}
