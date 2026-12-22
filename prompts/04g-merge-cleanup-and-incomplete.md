A rehearsal with two real builds found two faults that would spoil the night, and two in the morning report. Fix the causes below. Make one commit for each part, and write a failing test first.

1. `gh pr merge --delete-branch` empties the checkout's node_modules.
   `mergePr` in src/builder/github.ts passes `--delete-branch`. When the branch is checked out in a linked worktree, gh 2.106 runs `git worktree remove` on it during the merge, before our own `removeWorktree` unlinks the node_modules junction. Git for Windows follows the junction and deletes the real packages. The log showed our cleanup finding "is not a working tree", and then every round failed with "Cannot find package 'zod'".
   - Merge with `--squash` only. No gh or git command may remove a crew worktree except `removeWorktree`.
   - After the merge, once `removeWorktree` has removed the worktree, delete the local branch and then the branch on GitHub, with the usual connection retries. Branches that are already gone count as deleted. A branch that cannot be deleted is logged and never changes the build's outcome. If the worktree was left in place, leave the local branch too.
   - This must be safe to resume after a kill between any two of these steps.
   - Test that the merge command has no `--delete-branch`, and that the order is merge, unlink, worktree removal, branch deletion.

2. A finished build is thrown away because Tirion exits 1 with `exit_classification` "incomplete".
   Tirion wrote a good extractor and its test passed. It then chose to run the whole `npm test`, where test/worktree.test.ts cannot create a junction inside Tirion's sandbox (EPERM). Tirion ended the turn as incomplete (`recovery_exhausted`), and the Builder failed the build without running its own tests.
   - Tell Tirion in the build prompt to run only the given test command, never `npm test` or the whole suite, because the crew and GitHub run the rest.
   - When a run exits non-zero with the classification "incomplete" and the target's extractor and its test file both exist, go on to the Builder's own test run, for the first try and the fix attempt. Log the Tirion step as "incomplete", not "finished". Those tests, the scope check and the two required checks on GitHub still decide, so nothing merges more easily than before. Every other non-zero exit still fails the build.
   - Test both files present, one missing, and another classification.

3. The morning report after a kill and resume.
   - A build that ended before the kill is logged again when the resumed shift replays it, so it is counted and listed twice. Log each build's outcome once, inside its journaled step.
   - The line about the kill mixes UTC ("last seen alive at 14:07") with local time ("resumed at 19:38"). Use local time for both, as in the rest of the report.
   - Test both with a shift that is killed after a failed build.

If src/night/durable.ts still logs a detail field named `then`, rename it to `next_step`: SonarQube fails main on it.

Change nothing else. Add a comment only for a reason the code cannot show. Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
