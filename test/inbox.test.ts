import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approve, parseApproveArgs } from "../src/approve.ts";
import { readLastDecision } from "../src/gatekeeper/decisions.ts";
import { ApprovalRecordSchema } from "../src/gatekeeper/types.ts";
import { formatInbox, inboxEntries } from "../src/inbox.ts";
import { runNight } from "../src/night.ts";
import { createRunLog } from "../src/runlog.ts";
import { TARGETS, fakeVerdicts, fakeWeb } from "./fixtures/fake-web.ts";

const QUOTE = "Prices may be read by machines.";
const NIGHT_1 = new Date(2026, 11, 21, 2, 0, 0);
const NIGHT_2 = new Date(2026, 11, 22, 2, 0, 0);

async function night(dir: string, at: Date) {
  const now = () => at;
  const { verdicts } = fakeVerdicts({
    alpha: { verdict: "forbidden", quote: QUOTE, terms_url: "https://alpha.example/terms" },
    beta: { verdict: "unclear", quote: QUOTE, terms_url: "https://beta.example/terms" },
  });
  return runNight({
    targets: TARGETS,
    stateDir: join(dir, "state"),
    approvalsDir: join(dir, "approvals"),
    log: createRunLog({ dir: join(dir, "runs"), now }),
    get: fakeWeb().get,
    verdicts,
    now,
    staleAfterMs: 300,
  });
}

/** Every file under dir, so a test can show a refused approval wrote nothing. */
const listAll = async (dir: string): Promise<string[]> => (await readdir(dir, { recursive: true })).sort();

const request = (dir: string, targetId: string) => ({
  stateDir: join(dir, "state"),
  approvalsDir: join(dir, "approvals"),
  targets: TARGETS,
  targetId,
  by: "yash",
  now: new Date(2026, 11, 21, 9, 0, 0),
});

describe("approval inbox", () => {
  it("lists every target waiting for approval, with the verdict and whether its quote was verified", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-inbox-"));
    await night(dir, NIGHT_1);

    const entries = await inboxEntries(join(dir, "state"), TARGETS);

    expect(entries.map((e) => [e.target_id, e.verdict?.verdict ?? null, e.quote_verified])).toEqual([
      ["beta", "unclear", true],
      ["gamma", null, null],
    ]);
    const text = formatInbox(entries);
    expect(text).toContain(`"${QUOTE}" (verified in the stored terms)`);
    expect(text).toContain("npm run approve -- beta --by <your name>");
    expect(formatInbox([])).toBe("Nothing needs approval.\n");
  });

  it("approves tonight's terms hash, and the next night clears the target", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-inbox-"));
    await night(dir, NIGHT_1);
    const decision = await readLastDecision(join(dir, "state"), "beta");

    const result = await approve(request(dir, "beta"));

    expect(result.kind).toBe("approved");
    const record = ApprovalRecordSchema.parse(JSON.parse(await readFile(join(dir, "approvals", "beta.json"), "utf8")));
    expect(record).toMatchObject({ target_id: "beta", terms_sha256: decision?.terms_sha256, approved_by: "yash" });
    expect(record.approved_at).toMatch(/^2026-12-21T09:00:00\.000[+-]\d{2}:\d{2}$/);

    const next = await night(dir, NIGHT_2);
    expect(next.decisions.beta).toEqual({ outcome: "cleared", reason: "the model found the terms unclear; approved by yash for these terms" });
    expect((await inboxEntries(join(dir, "state"), TARGETS)).map((e) => e.target_id)).toEqual(["gamma"]);
  }, 30_000);

  it("refuses a blocked target, and one with no decision yet", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-inbox-"));
    expect(await approve(request(dir, "beta"))).toMatchObject({ kind: "refused", reason: expect.stringMatching(/no Gatekeeper decision/) });
    await night(dir, NIGHT_1);

    expect(await approve(request(dir, "alpha"))).toMatchObject({ kind: "refused", reason: expect.stringMatching(/alpha is blocked: terms forbid it/) });
    await expect(readFile(join(dir, "approvals", "alpha.json"), "utf8")).rejects.toThrow();
  });

  it.each([
    ["a relative path out of approvals/", "../x"],
    ["a deeper relative path", "../../somewhere"],
    ["an absolute path", join(tmpdir(), "tarantula-evil")],
    ["an unknown id", "delta"],
    ["an id with a separator", "beta/../../x"],
  ])("refuses %s and writes nothing", async (_label, targetId) => {
    const dir = await mkdtemp(join(tmpdir(), "tarantula-inbox-"));
    await night(dir, NIGHT_1);
    const before = await listAll(dir);

    const result = await approve(request(dir, targetId));

    expect(result).toMatchObject({ kind: "refused", reason: expect.stringMatching(/not a valid target id|not a target in targets.yaml/) });
    expect(await listAll(dir)).toEqual(before);
    expect(existsSync(join(dir, "x.json"))).toBe(false);
    expect(existsSync(`${join(tmpdir(), "tarantula-evil")}.json`)).toBe(false);
  }, 30_000);

  it("reads `<target id> --by <name>` and nothing else", () => {
    expect(parseApproveArgs(["beta", "--by", "yash"])).toEqual({ targetId: "beta", by: "yash" });
    expect(() => parseApproveArgs(["beta"])).toThrow(/usage/);
    expect(() => parseApproveArgs(["--by", "yash"])).toThrow(/usage/);
    expect(() => parseApproveArgs(["beta", "gamma", "--by", "yash"])).toThrow(/usage/);
    expect(() => parseApproveArgs(["beta", "--by", " "])).toThrow(/usage/);
  });
});
