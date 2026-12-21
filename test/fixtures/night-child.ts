/**
 * Runs the night in a child process against the fake web and hangs at one point, so the parent test
 * can kill it there. Usage: node test/fixtures/night-child.ts <work dir> <night ISO date> <hang point>
 *   in-terms:    inside beta's terms tool, while it fetches the page (the tool never finishes);
 *   after-terms: after beta's terms tool has finished and been journaled, before its checkpoint is saved.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeIds, runNight } from "../../src/night.ts";
import { createRunLog } from "../../src/runlog.ts";
import { TARGETS, fakeVerdicts, fakeWeb } from "./fake-web.ts";

const [dir, at, hangPoint] = process.argv.slice(2);
if (dir === undefined || at === undefined || (hangPoint !== "in-terms" && hangPoint !== "after-terms")) {
  throw new Error("usage: night-child.ts <dir> <iso date> in-terms|after-terms");
}
const now = () => new Date(at);
const hang = (): Promise<never> => {
  writeFileSync(join(dir, "hung"), hangPoint);
  setInterval(() => undefined, 1_000);
  return new Promise(() => undefined);
};

const { get } = fakeWeb(hangPoint === "in-terms" ? { hangOn: "https://beta.example/terms", onHang: () => void hang() } : {});

await runNight({
  targets: TARGETS,
  stateDir: join(dir, "state"),
  approvalsDir: join(dir, "approvals"),
  log: createRunLog({ dir: join(dir, "runs"), now }),
  get,
  verdicts: fakeVerdicts().verdicts,
  now,
  staleAfterMs: 300,
  onStepFinished: async (nodeId) => {
    if (hangPoint === "after-terms" && nodeId === nodeIds("beta").terms) await hang();
  },
});
