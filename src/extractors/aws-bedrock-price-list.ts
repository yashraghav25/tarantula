/**
 * AWS Price List offer files for Amazon Bedrock: one row per model and region with on-demand, standard
 * tier input and output text-token prices per 1M tokens. The Keeper passes the region index first and
 * then the region files it links to; pages without `products` (the index) are skipped. Never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const ProductSchema = z.looseObject({
  sku: z.string(),
  attributes: z.looseObject({
    model: z.string().optional(),
    provider: z.string().optional(),
    regionCode: z.string().optional(),
    inferenceType: z.string().optional(),
    service_tier: z.string().optional(),
    feature: z.string().optional(),
  }),
});
const DimensionSchema = z.looseObject({ unit: z.string(), pricePerUnit: z.looseObject({ USD: z.string().optional() }) });
const TermSchema = z.looseObject({ priceDimensions: z.record(z.string(), DimensionSchema) });
const OfferSchema = z.looseObject({
  products: z.record(z.string(), z.unknown()),
  terms: z.looseObject({ OnDemand: z.record(z.string(), z.record(z.string(), TermSchema)).optional() }),
});
type Offer = z.infer<typeof OfferSchema>;

const UNIT_TO_PER_1M: Readonly<Record<string, number>> = { "1k tokens": 1000, "1m tokens": 1 };
const SIDES: Readonly<Record<string, "input" | "output">> = {
  "input tokens": "input",
  "text input tokens": "input",
  "output tokens": "output",
  "text output tokens": "output",
};

type Half = { provider: string; model: string; region: string; source_url: string; input?: number; output?: number };

/** The single on-demand USD price of a SKU per 1M tokens, or null. */
function pricePer1m(offer: Offer, sku: string): number | null {
  const terms = Object.values(offer.terms.OnDemand?.[sku] ?? {});
  const dimensions = terms.flatMap((term) => Object.values(term.priceDimensions));
  if (dimensions.length !== 1) return null;
  const [dimension] = dimensions;
  const factor = UNIT_TO_PER_1M[dimension?.unit.toLowerCase() ?? ""];
  const usd = Number(dimension?.pricePerUnit.USD);
  return factor === undefined || !Number.isFinite(usd) ? null : Math.round(usd * factor * 1e6) / 1e6;
}

function isStandardOnDemand(attributes: z.infer<typeof ProductSchema>["attributes"]): boolean {
  const tierOk = attributes.service_tier === undefined || attributes.service_tier === "standard";
  const featureOk = attributes.feature === undefined || attributes.feature === "On-demand Inference";
  return tierOk && featureOk;
}

function collect(halves: Map<string, Half>, offer: Offer, raw: unknown, sourceUrl: string): void {
  const parsed = ProductSchema.safeParse(raw);
  if (!parsed.success) return;
  const { sku, attributes } = parsed.data;
  const side = SIDES[(attributes.inferenceType ?? "").toLowerCase()];
  if (side === undefined || attributes.model === undefined || attributes.regionCode === undefined || !isStandardOnDemand(attributes)) return;
  const price = pricePer1m(offer, sku);
  if (price === null) return;
  const id = `${attributes.model}|${attributes.regionCode}`;
  const half = halves.get(id) ?? { provider: attributes.provider ?? "Amazon", model: attributes.model, region: attributes.regionCode, source_url: sourceUrl };
  half[side] ??= price;
  halves.set(id, half);
}

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const halves = new Map<string, Half>();
  for (const page of pages) {
    const offer = OfferSchema.safeParse(JSON.parse(page.body));
    if (!offer.success) continue;
    for (const product of Object.values(offer.data.products)) collect(halves, offer.data, product, page.url);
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
