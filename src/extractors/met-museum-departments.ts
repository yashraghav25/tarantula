/**
 * The Met Collection API departments list: one row per department with its numeric id and display name.
 * Pages come from the Keeper; this never fetches.
 */
import { z } from "zod";
import type { ExtractInput } from "./contract.ts";

const PageSchema = z.looseObject({ departments: z.array(z.unknown()) });
const DepartmentSchema = z.looseObject({
  departmentId: z.number().finite(),
  displayName: z.string().trim().min(1),
});

export function extract({ pages, seenDate }: ExtractInput): unknown[] {
  const rows: unknown[] = [];
  for (const page of pages) {
    const body = PageSchema.parse(JSON.parse(page.body));
    for (const raw of body.departments) {
      const parsed = DepartmentSchema.safeParse(raw);
      if (!parsed.success) continue;
      rows.push({
        department_id: parsed.data.departmentId,
        department: parsed.data.displayName,
        source_url: page.url,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}
