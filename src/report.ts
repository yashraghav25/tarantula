/** `npm run report -- <shift id>`: writes a shift's morning report page again from its run log. */
import { writeMorningPage } from "./report/page.ts";
import { runLogDir } from "./runlog.ts";

const shiftId = process.argv[2];
if (shiftId === undefined) {
  console.error("Usage: npm run report -- <shift id>, such as 20261222-2251");
  process.exitCode = 2;
} else {
  const path = await writeMorningPage(runLogDir(), shiftId);
  console.log(path ?? `No lines for shift ${shiftId} in ${runLogDir()}/`);
  if (path === null) process.exitCode = 1;
}
