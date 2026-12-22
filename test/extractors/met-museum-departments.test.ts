import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/met-museum-departments.ts";
import { SEEN, target, validRows } from "./helpers.ts";

describe("met-museum-departments extractor", () => {
  it("reads every department from the fixture", async () => {
    const rows = await validRows("met-museum-departments", extract, ["page-1.json"]);
    expect(rows).toHaveLength(19);
    expect(rows).toContainEqual({
      department_id: 1,
      department: "American Decorative Arts",
      source_url: "https://collectionapi.metmuseum.org/public/collection/v1/departments",
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      department_id: 21,
      department: "Modern Art",
      source_url: "https://collectionapi.metmuseum.org/public/collection/v1/departments",
      seen_date: SEEN,
    });
    expect(rows.map((r) => r.department_id)).not.toContain(2);
  });

  it("leaves out records missing a field and returns no rows for an empty list", async () => {
    const page = (body: unknown) => ({ url: "https://collectionapi.metmuseum.org/x", contentType: "application/json", body: JSON.stringify(body) });
    const t = await target("met-museum-departments");
    const rows = extract({
      target: t,
      pages: [
        page({
          departments: [
            { departmentId: 4, displayName: "Arms and Armor" },
            { departmentId: 5 },
            { displayName: "No Id" },
            { departmentId: "6", displayName: "String Id" },
            { departmentId: 7, displayName: "   " },
          ],
        }),
        page({ departments: [] }),
      ],
      seenDate: SEEN,
    });
    expect(rows).toEqual([
      {
        department_id: 4,
        department: "Arms and Armor",
        source_url: "https://collectionapi.metmuseum.org/x",
        seen_date: SEEN,
      },
    ]);
  });
});
