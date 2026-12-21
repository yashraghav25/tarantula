import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const ALLOWED = ["fetch/polite.ts"];

/** Any way of reaching the network other than through src/fetch/polite.ts. */
const NETWORK_PATTERNS: readonly RegExp[] = [
  /(?<![\w$])fetch\s*\(/,
  /\.fetch\b/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /from\s+["'](?:node:)?(?:http|https|http2|net|tls|dgram)["']/,
  /from\s+["']undici["']/,
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
  });
}

function offenders(): string[] {
  return sourceFiles(SRC)
    .map((path) => relative(SRC, path).split(sep).join("/"))
    .filter((file) => !ALLOWED.includes(file))
    .filter((file) => {
      const text = readFileSync(join(SRC, file), "utf8");
      return NETWORK_PATTERNS.some((pattern) => pattern.test(text));
    });
}

describe("network access", () => {
  it("goes only through src/fetch/polite.ts", () => {
    expect(offenders()).toEqual([]);
  });

  it("would catch a direct call", () => {
    const caught = ["await fetch(url)", "globalThis.fetch(url)", 'import http from "node:http"'];
    for (const line of caught) expect(NETWORK_PATTERNS.some((p) => p.test(line))).toBe(true);
    expect(NETWORK_PATTERNS.some((p) => p.test("await politeGet({ url })"))).toBe(false);
  });
});
