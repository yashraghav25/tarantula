import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { TARGET_ID_PATTERN } from "./target-path.ts";

/**
 * How the Keeper gets every body a target's data is spread over, starting from `url`:
 * - `next_link`: each JSON page names the next one in `field` (Azure's `NextPageLink`), until it is empty;
 * - `link_map`: the first JSON body maps keys to relative links at `<map>.<key>.<link>` (AWS's region
 *   index); the Keeper fetches the links of the keys in `only`, resolved against the first URL.
 * `max_pages` caps the bodies fetched per round, the first one included.
 */
export const FollowSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("next_link"), field: z.string().min(1), max_pages: z.number().int().min(1).max(100) }),
  z.strictObject({
    kind: z.literal("link_map"),
    map: z.string().min(1),
    link: z.string().min(1),
    only: z.array(z.string().min(1)).min(1),
    max_pages: z.number().int().min(1).max(100),
  }),
]);
export type Follow = z.infer<typeof FollowSchema>;

/**
 * Optional per target:
 * - `refresh`: `round` (the default) keeps the target every Keeper round; `daily` collects it in the first
 *   round after its extractor is on main and not again that shift once a round has succeeded.
 * - `number_fields`: names from `fields` whose values must be finite numbers (default none). `_usd_per_1m`
 *   fields keep their own rule whether listed or not; every other field is a non-empty string.
 */
/** Names in src/extractors/ that are not a target's extractor, so no target may take them as its id. */
export const RESERVED_TARGET_IDS: readonly string[] = ["contract", "shared"];

export const TargetSchema = z
  .strictObject({
    id: z
      .string()
      .regex(TARGET_ID_PATTERN, "id must be 1 to 64 lowercase letters, digits and hyphens, starting with a letter or digit")
      .refine((id) => !RESERVED_TARGET_IDS.includes(id), { message: "id is reserved: src/extractors/contract.ts and src/extractors/shared/ are not a target's extractor" }),
    kind: z.enum(["api", "page"]),
    url: z.url({ protocol: /^https$/ }),
    terms_url: z.url({ protocol: /^https$/ }),
    fields: z.array(z.string().min(1)).min(1),
    min_delay_seconds: z.number().nonnegative().default(10),
    follow: FollowSchema.optional(),
    refresh: z.enum(["round", "daily"]).optional(),
    number_fields: z.array(z.string().min(1)).optional(),
  })
  .superRefine((target, ctx) => {
    (target.number_fields ?? []).forEach((name, i) => {
      if (!target.fields.includes(name)) ctx.addIssue({ code: "custom", path: ["number_fields", i], message: `number field ${name} is not in fields` });
    });
  });

export const TargetsFileSchema = z
  .strictObject({ targets: z.array(TargetSchema).min(1) })
  .refine((file) => new Set(file.targets.map((t) => t.id)).size === file.targets.length, {
    message: "target ids must be unique",
  });

export type Target = z.infer<typeof TargetSchema>;

/** How often the Keeper collects a target: `round` unless targets.yaml says `daily`. */
export const refreshOf = (target: Target): "round" | "daily" => target.refresh ?? "round";

/** The target's number fields, other than the `_usd_per_1m` ones, which have their own rule. */
export const numberFieldsOf = (target: Target): string[] => (target.number_fields ?? []).filter((name) => !name.endsWith("_usd_per_1m"));

export function parseTargets(yamlText: string): Target[] {
  return TargetsFileSchema.parse(parse(yamlText)).targets;
}

export async function loadTargets(path = "targets.yaml"): Promise<Target[]> {
  return parseTargets(await readFile(path, "utf8"));
}
