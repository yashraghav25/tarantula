import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasExtractorFile, isMissingPackage, runExtractorFile } from "../src/keeper/extract-run.ts";
import type { Target } from "../src/targets.ts";

const SEEN = "2026-12-22";
const target = (id: string): Target => ({ id, kind: "api", url: `https://${id}.example/x`, terms_url: `https://${id}.example/t`, fields: ["model"], min_delay_seconds: 0 });
const input = (id: string, body = "{}") => ({ target: target(id), pages: [{ url: `https://${id}.example/x`, contentType: null, body }], seenDate: SEEN });

async function extractorsDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tarantula-extract-"));
  await mkdir(join(dir, "shared"), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return dir;
}

describe("running an extractor in its own worker", () => {
  it("always runs the extractor and its shared helpers as they are on disk now, in the same process", async () => {
    const dir = await extractorsDir({
      "shared/helper.ts": "export const label = (n: number): string => `v1-${n}`;\n",
      "first.ts": 'import { label } from "./shared/helper.ts";\nexport const extract = () => [{ model: label(1) }];\n',
    });
    expect(await runExtractorFile(join(dir, "first.ts"), input("first"))).toEqual({ kind: "rows", rows: [{ model: "v1-1" }] });

    // A merge during the shift: the helper gains an export and changes its behaviour; a new extractor uses the export.
    await writeFile(join(dir, "shared/helper.ts"), "export const label = (n: number): string => `v2-${n}`;\nexport const twice = (s: string): string => s + s;\n");
    await writeFile(join(dir, "second.ts"), 'import { label, twice } from "./shared/helper.ts";\nexport const extract = () => [{ model: twice(label(2)) }];\n');

    expect(await runExtractorFile(join(dir, "second.ts"), input("second"))).toEqual({ kind: "rows", rows: [{ model: "v2-2v2-2" }] });
    expect(await runExtractorFile(join(dir, "first.ts"), input("first"))).toEqual({ kind: "rows", rows: [{ model: "v2-1" }] });
  });

  it("passes the target, pages and date, and gives back a 7 MB page's 10,000 rows", async () => {
    const dir = await extractorsDir({
      "big.ts": [
        "export function extract({ target, pages, seenDate }: { target: { id: string }; pages: { url: string; body: string }[]; seenDate: string }) {",
        "  const size = pages[0]?.body.length ?? 0;",
        "  return Array.from({ length: 10000 }, (_, i) => ({ model: `${target.id}-${i}-${size}`, source_url: pages[0]?.url, seen_date: seenDate }));",
        "}",
        "",
      ].join("\n"),
    });
    const body = "x".repeat(7 * 1024 * 1024);
    const ran = await runExtractorFile(join(dir, "big.ts"), input("big", body));
    expect(ran.kind).toBe("rows");
    const rows = ran.kind === "rows" ? (ran.rows as { model: string; source_url: string; seen_date: string }[]) : [];
    expect(rows).toHaveLength(10_000);
    expect(rows[9_999]).toEqual({ model: `big-9999-${body.length}`, source_url: "https://big.example/x", seen_date: SEEN });
  }, 60_000);

  it("stops an extractor that never returns, and reports one that throws on import, throws, or has no extract", async () => {
    const dir = await extractorsDir({
      "forever.ts": "export function extract() { for (;;) { /* never returns */ } }\n",
      "import-throws.ts": 'throw new RangeError("broken at import");\nexport const extract = () => [];\n',
      "throws.ts": 'export const extract = () => { throw new TypeError("bad page"); };\n',
      "not-array.ts": "export const extract = () => 42;\n",
      "no-export.ts": "export const other = 1;\n",
    });
    expect(await runExtractorFile(join(dir, "forever.ts"), input("forever"), 500)).toEqual({ kind: "error", name: "TimeoutError", message: "extract did not finish within 1 s" });
    expect(await runExtractorFile(join(dir, "import-throws.ts"), input("a"))).toEqual({ kind: "error", name: "RangeError", message: "broken at import" });
    expect(await runExtractorFile(join(dir, "throws.ts"), input("a"))).toEqual({ kind: "error", name: "TypeError", message: "bad page" });
    expect(await runExtractorFile(join(dir, "not-array.ts"), input("a"))).toMatchObject({ kind: "error", message: "extract returned number, not an array" });
    expect(await runExtractorFile(join(dir, "no-export.ts"), input("a"))).toEqual({ kind: "no_export" });
    expect(await runExtractorFile(join(dir, "missing.ts"), input("a"))).toEqual({ kind: "missing" });
  });

  it("tells a package missing from node_modules (the crew's setup) from a missing relative file (the extractor)", async () => {
    const dir = await extractorsDir({
      "no-package.ts": 'import { z } from "tarantula-no-such-package";\nexport const extract = () => [z];\n',
      "no-file.ts": 'import { helper } from "./shared/no-such-helper.ts";\nexport const extract = () => [helper];\n',
    });
    const noPackage = await runExtractorFile(join(dir, "no-package.ts"), input("a"));
    const noFile = await runExtractorFile(join(dir, "no-file.ts"), input("a"));

    expect(noPackage).toMatchObject({ kind: "error", code: "ERR_MODULE_NOT_FOUND", message: expect.stringMatching(/^Cannot find package 'tarantula-no-such-package'/) });
    expect(isMissingPackage(noPackage)).toBe(true);
    expect(noFile).toMatchObject({ kind: "error", code: "ERR_MODULE_NOT_FOUND" });
    expect(isMissingPackage(noFile)).toBe(false);
  });

  it("tells whether an extractor exists from its file alone, without importing it", async () => {
    const dir = await extractorsDir({ "import-throws.ts": 'throw new Error("never imported");\n' });
    expect(hasExtractorFile(dir, "import-throws")).toBe(true);
    expect(hasExtractorFile(dir, "missing")).toBe(false);
  });
});
