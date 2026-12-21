/**
 * Runs the night in a child process against the fake web, hanging on beta's terms page so the
 * parent test can kill it there. Usage: node test/fixtures/night-child.ts <work dir> <night ISO date>
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runNight } from "../../src/night.ts";
import { createRunLog } from "../../src/runlog.ts";
import { TARGETS, fakeWeb } from "./fake-web.ts";

const [dir, at] = process.argv.slice(2);
if (dir === undefined || at === undefined) throw new Error("usage: night-child.ts <dir> <iso date>");
const now = () => new Date(at);

const { get } = fakeWeb({
  hangOn: "https://beta.example/terms",
  onHang: () => writeFileSync(join(dir, "hung"), "beta terms"),
});

await runNight({
  targets: TARGETS,
  stateDir: join(dir, "state"),
  approvalsDir: join(dir, "approvals"),
  log: createRunLog({ dir: join(dir, "runs"), now }),
  get,
  now,
});
