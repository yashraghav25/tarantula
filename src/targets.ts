import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import { TARGET_ID_PATTERN } from "./target-path.ts";

export const TargetSchema = z.strictObject({
  id: z.string().regex(TARGET_ID_PATTERN, "id must be 1 to 64 lowercase letters, digits and hyphens, starting with a letter or digit"),
  kind: z.enum(["api", "page"]),
  url: z.url({ protocol: /^https$/ }),
  terms_url: z.url({ protocol: /^https$/ }),
  fields: z.array(z.string().min(1)).min(1),
  min_delay_seconds: z.number().nonnegative().default(10),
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
