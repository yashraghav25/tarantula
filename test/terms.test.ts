import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PoliteGet, PoliteResult } from "../src/fetch/polite.ts";
import { extractText, fetchTerms, readApproval, sha256, stableTermsText, termsState, termsTextPath } from "../src/gatekeeper/terms.ts";
import type { Target } from "../src/targets.ts";

const target: Target = {
  id: "demo",
  kind: "api",
  url: "https://a.example/prices",
  terms_url: "https://a.example/terms",
  fields: ["model"],
  min_delay_seconds: 10,
};

const PAGE = `<!doctype html><html><head><title>T</title><style>p{}</style></head>
<body><header>Site</header><!-- hidden --><script>var x = "<p>no</p>";</script>
<h1>Terms of Use</h1><p>You may not   <b>automatically</b> extract data.</p><p>Fish &amp; chips&nbsp;&#169;</p></body></html>`;

const okPage = (body: string): PoliteResult => ({ kind: "ok", url: target.terms_url, status: 200, contentType: "text/html; charset=utf-8", body });

function countingGet(result: PoliteResult) {
  let calls = 0;
  const get: PoliteGet = async () => {
    calls++;
    return result;
  };
  return { get, calls: () => calls };
}

const tempState = () => mkdtemp(join(tmpdir(), "tarantula-terms-"));

describe("extractText", () => {
  it("keeps visible text, one block per line, and drops head, scripts, styles and comments", () => {
    expect(extractText(PAGE, "text/html")).toBe("Site\nTerms of Use\nYou may not automatically extract data.\nFish & chips \u00a9");
  });

  it("keeps plain text as it is, apart from whitespace", () => {
    expect(extractText("a  b\r\n\r\nc", "text/plain")).toBe("a b\nc");
  });

  it("survives an unclosed script", () => {
    expect(extractText("<p>before</p><script>while(1)", "text/html")).toBe("before");
  });

  it.each([
    ["a<pre>b</PRE>c", "a\nb\nc"],
    ["a<p class='x'>b<br/>c", "a\nb\nc"],
    ["a<H2 id=t>b</h2>c", "a\nb\nc"],
    ["a<pre-x>b", "a\nb"],
    ["a<prefix>b<span>c</span>d", "a b c d"],
    ["a<a <p>b", "a<a\nb"],
    ["a<div <span>b", "a\nb"],
    ["x <p unclosed", "x <p unclosed"],
    ["x </ p>y", "x y"],
  ])("breaks lines at block tags and spaces out other tags: %j", (html, expected) => {
    expect(extractText(html, "text/html")).toBe(expected);
  });

  it("finishes quickly on long hostile input", () => {
    const hostile = [
      "<p".repeat(50_000),
      `<div ${"a=b ".repeat(50_000)}`,
      "</".repeat(50_000),
      `<span ${"x".repeat(100_000)}`,
      "<!--".repeat(20_000),
      "<script".repeat(20_000),
    ].join("");
    const started = performance.now();
    const text = extractText(hostile, "text/html");
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(text.length).toBeGreaterThan(0);
  });
});

describe("stable terms text", () => {
  const fixture = (n: number) => readFile(join(import.meta.dirname, "fixtures", "terms", `azure-retail-prices-${n}.txt`), "utf8");

  it("hashes two real Microsoft snapshots that differ only in their trace id the same", async () => {
    const [first, second] = await Promise.all([fixture(1), fixture(2)]);
    expect(sha256(first)).not.toBe(sha256(second));
    expect(sha256(stableTermsText(first))).toBe(sha256(stableTermsText(second)));
    expect(stableTermsText(first)).not.toMatch(/Trace Id/);
  });

  it("still changes the hash when the terms themselves change", async () => {
    const first = await fixture(1);
    const edited = first.replace("Skip to main content", "Skip to main  content now");
    expect(edited).not.toBe(first);
    expect(sha256(stableTermsText(edited))).not.toBe(sha256(stableTermsText(first)));
    expect(stableTermsText("Trace Id: 123\nThis is the Trace Id: abc and more")).toBe("Trace Id: 123\nThis is the Trace Id: abc and more");
  });
});

describe("fetchTerms", () => {
  it("stores the text under state/terms/<id>/<sha256>.txt and returns the hash", async () => {
    const stateDir = await tempState();
    const { get } = countingGet(okPage(PAGE));

    const result = await fetchTerms(target, stateDir, "2026-12-21", get);

    const text = extractText(PAGE, "text/html");
    expect(result).toEqual({ kind: "ok", sha256: sha256(text), reused: false });
    expect(await readFile(termsTextPath(stateDir, "demo", sha256(text)), "utf8")).toBe(text);
  });

  it("does not fetch twice in one night", async () => {
    const stateDir = await tempState();
    const { get, calls } = countingGet(okPage(PAGE));

    const first = await fetchTerms(target, stateDir, "2026-12-21", get);
    const second = await fetchTerms(target, stateDir, "2026-12-21", get);
    await fetchTerms(target, stateDir, "2026-12-22", get);

    expect(second).toEqual({ ...first, reused: true });
    expect(calls()).toBe(2);
  });

  it.each<[PoliteResult, RegExp]>([
    [{ kind: "refused", url: target.terms_url, status: 403, retryAfter: null, reason: "HTTP 403" }, /refused/],
    [{ kind: "http_error", url: target.terms_url, status: 500 }, /HTTP 500/],
    [{ kind: "network_error", url: target.terms_url, message: "timeout" }, /unreachable/],
    [okPage("<script>x</script>"), /no readable text/],
  ])("reports a page it cannot read as unavailable", async (result, reason) => {
    const { get } = countingGet(result);
    const fetched = await fetchTerms(target, await tempState(), "2026-12-21", get);
    expect(fetched).toMatchObject({ kind: "unavailable", reason: expect.stringMatching(reason) });
  });
});

describe("approvals and terms state", () => {
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);
  const approval = { target_id: "demo", terms_sha256: hashA, approved_by: "yash", approved_at: "2026-12-20T09:00:00+05:30" };

  it("reads a valid approval, and treats a missing one as none", async () => {
    const dir = await tempState();
    expect(await readApproval(dir, "demo")).toEqual({ record: null, problem: null });
    await writeFile(join(dir, "demo.json"), JSON.stringify(approval));
    expect(await readApproval(dir, "demo")).toEqual({ record: approval, problem: null });
  });

  it("treats a broken or mismatched approval file as no approval, and says why", async () => {
    const dir = await tempState();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "demo.json"), "{not json");
    expect(await readApproval(dir, "demo")).toMatchObject({ record: null, problem: expect.stringMatching(/not valid JSON/) });
    await writeFile(join(dir, "demo.json"), JSON.stringify({ ...approval, terms_sha256: "short" }));
    expect(await readApproval(dir, "demo")).toMatchObject({ record: null, problem: expect.stringMatching(/invalid/) });
    await writeFile(join(dir, "demo.json"), JSON.stringify({ ...approval, target_id: "other" }));
    expect(await readApproval(dir, "demo")).toMatchObject({ record: null, problem: expect.stringMatching(/names target other/) });
  });

  it("is unchanged, changed, unapproved or unavailable", () => {
    const url = target.terms_url;
    expect(termsState(url, { kind: "ok", sha256: hashA, reused: false }, approval).status).toBe("unchanged");
    expect(termsState(url, { kind: "ok", sha256: hashB, reused: false }, approval)).toEqual({
      status: "changed",
      terms_url: url,
      sha256: hashB,
      approved_sha256: hashA,
    });
    expect(termsState(url, { kind: "ok", sha256: hashB, reused: false }, null).status).toBe("unapproved");
    expect(termsState(url, { kind: "unavailable", reason: "x" }, approval).status).toBe("unavailable");
  });
});
