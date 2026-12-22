/**
 * Runs a shift in a child process and hangs on one prices request or one Tirion build, so the parent test
 * can kill it there.
 * Usage: node test/fixtures/shift-child.ts <work dir> <world options as JSON>
 * The options are shiftWorld's, without onHang: the child writes <work dir>/hung when it hangs.
 * The shift runs on its own simulated clock (see shiftWorld), started at the real time.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runShift } from "../../src/shift/durable.ts";
import { shiftWorld, type WorldOptions } from "./shift-world.ts";

const [dir, json] = process.argv.slice(2);
if (dir === undefined || json === undefined) throw new Error("usage: shift-child.ts <dir> <world options json>");
const options = JSON.parse(json) as WorldOptions;
await runShift(await shiftWorld(dir, { ...options, onHang: () => writeFileSync(join(dir, "hung"), "yes") }));
