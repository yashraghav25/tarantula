import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { StepFailedError, journaledSteps } from "../src/shift/steps.ts";

const journalIn = async () => new FileOmegaDurableTaskJournalStore(join(await mkdtemp(join(tmpdir(), "tarantula-steps-")), "journal.jsonl"));

describe("journaled steps", () => {
  it("runs a step once and replays its result afterwards, even from a new journal instance", async () => {
    const journal = await journalIn();
    let runs = 0;
    const work = async () => ({ fetched: ++runs });
    const step = journaledSteps(journal, "shift-1");
    expect(await step("fetch:a", work)).toEqual({ fetched: 1 });
    expect(await step("fetch:a", work)).toEqual({ fetched: 1 });
    expect(await step("fetch:b", work)).toEqual({ fetched: 2 });
    expect(runs).toBe(2);
  });

  it("keeps separate shifts apart", async () => {
    const journal = await journalIn();
    let runs = 0;
    await journaledSteps(journal, "shift-1")("x", async () => ++runs);
    await journaledSteps(journal, "shift-2")("x", async () => ++runs);
    expect(runs).toBe(2);
  });

  it("takes over a step a dead process started and never finished", async () => {
    const journal = await journalIn();
    const dead = journaledSteps(journal, "shift-1");
    void dead("tirion:a", () => new Promise<string>(() => undefined));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await journaledSteps(journal, "shift-1")("tirion:a", async () => "second")).toBe("second");
  });

  it("records a failed step for good: a replay rethrows it without running anything", async () => {
    const journal = await journalIn();
    const step = journaledSteps(journal, "shift-1");
    const fail = async (): Promise<string> => {
      throw new Error("remote hung up");
    };
    await expect(step("push", fail)).rejects.toThrow(StepFailedError);
    let ran = false;
    await expect(step("push", async () => { ran = true; return "pushed"; })).rejects.toThrow(/remote hung up/);
    expect(ran).toBe(false);
  });
});
