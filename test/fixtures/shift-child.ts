/**
 * Runs a shift in a child process and hangs on one prices request, so the parent test can kill it there.
 * Usage: node test/fixtures/shift-child.ts <work dir> <round interval ms> <rounds> <request to hang on>
 * The shift runs on its own simulated clock (see shiftWorld), started at the real time.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runShift } from "../../src/shift/durable.ts";
import { shiftWorld } from "./shift-world.ts";

const [dir, interval, rounds, hangOn] = process.argv.slice(2);
if (dir === undefined) throw new Error("usage: shift-child.ts <dir> <interval ms> <rounds> <hang on request>");
await runShift(
  await shiftWorld(dir, {
    roundIntervalMs: Number(interval),
    rounds: Number(rounds),
    hangOnRequest: Number(hangOn),
    onHang: () => writeFileSync(join(dir, "hung"), "yes"),
  }),
);
