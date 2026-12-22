/**
 * models.dev API: one row per provider model with its input and output price per 1M tokens.
 * Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const TextSchema = z.string().trim().min(1);

const CostSchema = z.looseObject({
  input: z.number().finite().nonnegative(),
  output: z.number().finite().nonnegative(),
});

const ModelSchema = z.looseObject({
  id: TextSchema,
  cost: CostSchema,
});

const ProviderSchema = z.looseObject({
  name: TextSchema,
  models: z.record(z.string(), z.unknown()),
});

const PageSchema = z.record(z.string(), z.unknown());

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const rawProvider of Object.values(body)) {
      const provider = ProviderSchema.safeParse(rawProvider);
      if (!provider.success) continue;
      for (const rawModel of Object.values(provider.data.models)) {
        const model = ModelSchema.safeParse(rawModel);
        if (!model.success) continue;
        rows.push({
          provider: provider.data.name,
          model: model.data.id,
          input_usd_per_1m: model.data.cost.input,
          output_usd_per_1m: model.data.cost.output,
          source_url: page.url,
          seen_date: seenDate,
        });
      }
    }
  }
  return rows;
}
