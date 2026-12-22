import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTirionBuilds, type TirionBuilds } from "../src/builder/tirion-build.ts";
import { createRunLog } from "../src/runlog.ts";

const FAKE_TIRION = join(import.meta.dirname, "fixtures", "fake-tirion.mjs");
const AT = new Date(2026, 11, 22, 1, 30, 0);
const ok = { exit: 0, result: { schema_version: 1, session_id: "build-1", final_text: "done", exit_code: 0, exit_classification: "success", model_steps: 3 } };

type Call = { args: string[]; prompt: string; env: Record<string, string | null> };

let dir: string;
let builds: TirionBuilds | undefined;
const hostLocalAppData = process.env.LOCALAPPDATA;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tarantula-build-"));
  process.env.DEEPSEEK_API_KEY = "test-deepseek-key";
  process.env.PARENT_ONLY_SECRET = "must-not-leak";
  process.env.LOCALAPPDATA = join(dir, "localappdata");
});

afterEach(() => {
  builds?.dispose();
  builds = undefined;
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.PARENT_ONLY_SECRET;
  if (hostLocalAppData === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = hostLocalAppData;
});

async function runBuild(): Promise<Call[]> {
  const control = join(dir, "control.json");
  await writeFile(control, JSON.stringify({ responses: [ok] }));
  const promptFile = join(dir, "prompt.md");
  await writeFile(promptFile, "Write the extractor.\n");
  builds = await createTirionBuilds({
    command: process.execPath,
    commandPrefix: [FAKE_TIRION, control],
    settingsPath: join(dir, "crew.toml"),
    tirionHome: join(dir, "state", "tirion-home"),
    stateDir: join(dir, "state"),
    log: createRunLog({ dir: join(dir, "runs"), now: () => AT }),
  });
  const result = await builds.run({ worktree: dir, promptFile, sessionId: "build-1", continuing: false, routeArgs: [], task: "Build demo" });
  expect(result.exitCode).toBe(0);
  const file = `${control}.calls.jsonl`;
  return existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as Call) : [];
}

describe("Tirion build", () => {
  it("runs Tirion in build mode inside the required shell sandbox, recording asks instead of failing, without network", async () => {
    const [call] = await runBuild();

    expect(call?.args).toEqual([
      "--prompt", `@${join(dir, "prompt.md")}`,
      "--mode", "build", "--format", "result-json",
      "--prompt-permission-mode", "allow-and-record", "--shell-sandbox", "required",
      "--timeout", "1800", "--session-id", "build-1",
    ]);
    expect(call?.args).not.toContain("--allow-network");
    expect(call?.prompt).toBe("Write the extractor.\n");
  });

  it("gives the build only the crew settings, its own home, the DeepSeek key and LOCALAPPDATA for the sandbox", async () => {
    const [call] = await runBuild();

    expect(call?.env).toEqual({
      TIRION_SETTINGS_PATH: join(dir, "crew.toml"),
      TIRION_HOME: join(dir, "state", "tirion-home"),
      DEEPSEEK_API_KEY: "test-deepseek-key",
      LOCALAPPDATA: join(dir, "localappdata"),
      PARENT_ONLY_SECRET: null,
    });
  });
});
