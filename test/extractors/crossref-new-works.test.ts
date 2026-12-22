import { describe, expect, it } from "vitest";
import { extract } from "../../src/extractors/crossref-new-works.ts";
import { SEEN, target, validRows } from "./helpers.ts";

const URL = "https://api.crossref.org/works?rows=20&sort=created&order=desc&select=DOI,title,publisher,type,created";

describe("crossref-new-works extractor", () => {
  it("maps every work with a title into a valid row", async () => {
    const rows = await validRows("crossref-new-works", extract, ["page-1.json"]);
    expect(rows).toHaveLength(19);
    expect(rows[0]).toEqual({
      doi: "10.4025/29a.v6.i12.85737",
      title: "Como analisar imagens em livros didáticos de História?",
      publisher: "Universidade Estadual de Maringa",
      type: "journal-article",
      created_at: "2026-12-22T16:58:15Z",
      source_url: URL,
      seen_date: SEEN,
    });
    expect(rows).toContainEqual({
      doi: "10.6019/s-bsst3676",
      title: "Karyotypic orthoselection in Dendropsophus treefrogs: labile arm numbers, no directional trend, and pericentric inversions limited to specific pairs",
      publisher: "EMBL-EBI",
      type: "dataset",
      created_at: "2026-12-22T16:57:45Z",
      source_url: URL,
      seen_date: SEEN,
    });
  });

  it("leaves out a work with no title", async () => {
    const rows = await validRows("crossref-new-works", extract, ["page-1.json"]);
    expect(rows.some((row) => row.doi === "10.1002/jcnd.v12.5")).toBe(false);
    expect(new Set(rows.map((row) => row.source_url))).toEqual(new Set([URL]));
  });

  it("returns no rows for an empty work list", async () => {
    const page = { url: URL, contentType: "application/json", body: '{"message":{"items":[]}}' };
    expect(extract({ target: await target("crossref-new-works"), pages: [page], seenDate: SEEN })).toEqual([]);
  });
});
