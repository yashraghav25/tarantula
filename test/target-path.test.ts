import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hashPath, targetPath } from "../src/target-path.ts";
import { parseTargets } from "../src/targets.ts";

const DIR = join(tmpdir(), "tarantula-paths");

describe("targetPath", () => {
  it("builds a path inside the directory for a safe id", () => {
    expect(targetPath(DIR, "aws-bedrock-price-list", ".json")).toBe(resolve(DIR, "aws-bedrock-price-list.json"));
    expect(targetPath(DIR, "a".repeat(64))).toBe(resolve(DIR, "a".repeat(64)));
  });

  it.each(["../x", "..", "a/b", "a\\b", resolve(DIR, "..", "x"), "C:\\x", "", "Upper", "-lead", "a.b", "a".repeat(65)])(
    "refuses %j",
    (id) => {
      expect(() => targetPath(DIR, id, ".json")).toThrow();
    },
  );

  it("refuses a suffix that climbs out of the directory", () => {
    expect(() => targetPath(DIR, "a", "/../../x")).toThrow(/outside/);
  });
});

describe("hashPath", () => {
  it("accepts only a lowercase hex SHA-256", () => {
    expect(hashPath(DIR, "b".repeat(64), ".txt")).toBe(resolve(DIR, `${"b".repeat(64)}.txt`));
    expect(() => hashPath(DIR, "../x")).toThrow();
    expect(() => hashPath(DIR, "B".repeat(64))).toThrow();
  });
});

describe("target ids in targets.yaml", () => {
  const row = (id: string) => `targets:\n  - {id: '${id}', kind: api, url: 'https://a.example/x', terms_url: 'https://a.example/t', fields: [x]}\n`;

  it.each(["../x", "a/b", "Upper", "a".repeat(65), ""])("refuses %j at load", (id) => {
    expect(() => parseTargets(row(id))).toThrow();
  });

  it("accepts 1 to 64 lowercase letters, digits and hyphens", () => {
    expect(parseTargets(row(`x${"-".repeat(63)}`))[0]?.id).toHaveLength(64);
  });
});
