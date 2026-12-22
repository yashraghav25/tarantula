/**
 * AWS Price List offer files for Amazon Bedrock: one row per model and region with on-demand, standard
 * tier input and output text-token prices per 1M tokens. Reading the offer files is shared with every AWS
 * price list target (src/extractors/shared/aws-price-list.ts). Never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";
import { offerProducts, usdPerUnit, type OfferProduct } from "./shared/aws-price-list.ts";

const AttributesSchema = z.looseObject({
  model: z.string().optional(),
  provider: z.string().optional(),
  regionCode: z.string().optional(),
  inferenceType: z.string().optional(),
  service_tier: z.string().optional(),
  feature: z.string().optional(),
});
type Attributes = z.infer<typeof AttributesSchema>;

const UNIT_TO_PER_1M: Readonly<Record<string, number>> = { "1k tokens": 1000, "1m tokens": 1 };
const SIDES: Readonly<Record<string, "input" | "output">> = {
  "input tokens": "input",
  "text input tokens": "input",
  "output tokens": "output",
  "text output tokens": "output",
};

type Half = { provider: string; model: string; region: string; source_url: string; input?: number; output?: number };

/** The product's single on-demand USD price per 1M tokens, or null. */
function pricePer1m(product: OfferProduct): number | null {
  if (product.dimensions.length !== 1) return null;
  const [dimension] = product.dimensions;
  if (dimension === undefined) return null;
  const factor = UNIT_TO_PER_1M[dimension.unit.toLowerCase()];
  const usd = usdPerUnit(dimension);
  return factor === undefined || usd === null ? null : Math.round(usd * factor * 1e6) / 1e6;
}

function isStandardOnDemand(attributes: Attributes): boolean {
  const tierOk = attributes.service_tier === undefined || attributes.service_tier === "standard";
  const featureOk = attributes.feature === undefined || attributes.feature === "On-demand Inference";
  return tierOk && featureOk;
}

function collect(halves: Map<string, Half>, product: OfferProduct): void {
  const parsed = AttributesSchema.safeParse(product.attributes);
  if (!parsed.success) return;
  const attributes = parsed.data;
  const side = SIDES[(attributes.inferenceType ?? "").toLowerCase()];
  if (side === undefined || attributes.model === undefined || attributes.regionCode === undefined || !isStandardOnDemand(attributes)) return;
  const price = pricePer1m(product);
  if (price === null) return;
  const id = `${attributes.model}|${attributes.regionCode}`;
  const half = halves.get(id) ?? { provider: attributes.provider ?? "Amazon", model: attributes.model, region: attributes.regionCode, source_url: product.sourceUrl };
  half[side] ??= price;
  halves.set(id, half);
}

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const halves = new Map<string, Half>();
  for (const product of offerProducts(pages)) collect(halves, product);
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
