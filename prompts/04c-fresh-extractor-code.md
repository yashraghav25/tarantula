Three fixes before the one real run. Make one commit for each.

1. A shift must always run the extractor code that is on disk. `loadExtractor` in src/keeper/keeper.ts imports `<id>.ts?v=<mtime>`, but the files that extractor imports keep their plain URL, and Node caches them for the life of the process. During a shift the crew now merges changes to src/extractors/shared/. The next extractor that needs a new export then fails with "does not provide an export named ...", or silently runs old helper code. Worse, `unbuilt()` in src/shift/run.ts calls `loadExtractor` inside the journaled choice, so that error ends the whole shift.
   - Run each extraction in its own worker thread (`node:worker_threads`), which has its own module cache. The worker imports the extractor file, calls `extract` with the target, pages and date, and posts back the rows, or the error's name and message, or that there is no `extract` export. Stop it after 60 seconds.
   - The outcomes keep their meaning: an exception, a failed import or a timeout is an `extractor_exception` breakage; a missing export is `no_extractor_export`; a missing file is `no_extractor`. Nothing an extractor does may throw into the shift.
   - Where the shift only needs to know whether an extractor exists (`unbuilt()` and the round's `hasExtractor` step), check that the file exists. Do not import it.
   - Test with real files in a temporary directory: extract with one extractor that uses a shared helper; then add an export to the helper and a second extractor that uses it, and change the helper's behaviour for the first; both must give the new result in the same process. Also test an extractor that never returns, one that throws on import, and a shift that goes on after each of them.
   - Check that it works with a 7 MB page and 10,000 rows, on Node 22.18 as well as 26.

2. When a build ends with `budget_reached`, choose no more builds that shift, first try or repair. Today every remaining target would still be fetched and given a worktree only to be refused. Log the targets not built in one `for_morning_report` line that gives the reason. Keeper rounds go on as before. Journal it so a replay takes the same path, and test it.

3. The morning report's "Needs you" lists a PR left for a human twice: once from the shift's `for_morning_report` line and once from the build. List each target once, with the PR link and the reason. When a source was skipped because its terms were unclear, give the reason under Refused too, titled "Refused or skipped". Update the test.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
