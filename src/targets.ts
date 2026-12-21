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

export const TargetSchema = z.strictObject({
  id: z.string().regex(TARGET_ID_PATTERN, "id must be 1 to 64 lowercase letters, digits and hyphens, starting with a letter or digit"),
  kind: z.enum(["api", "page"]),
  url: z.url({ protocol: /^https$/ }),
  terms_url: z.url({ protocol: /^https$/ }),
  fields: z.array(z.string().min(1)).min(1),
  min_delay_seconds: z.number().nonnegative().default(10),
  follow: FollowSchema.optional(),
});

export const TargetsFileSchema = z
  .strictObject({ targets: z.array(TargetSchema).min(1) })
  .refine((file) => new Set(file.targets.map((t) => t.id)).size === file.targets.length, {
    message: "target ids must be unique",
  });

export type Target = z.infer<typeof TargetSchema>;

export function parseTargets(yamlText: string): Target[] {
  return TargetsFileSchema.parse(parse(yamlText)).targets;
}

export async function loadTargets(path = "targets.yaml"): Promise<Target[]> {
  return parseTargets(await readFile(path, "utf8"));
}
