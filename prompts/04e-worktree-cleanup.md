A rehearsal with a real pull request found a fault that would ruin the run. After the first merge, the checkout's own `node_modules` was empty, and every extractor then failed with "Cannot find package 'zod'".

The cause: `removeWorktree` in src/builder/worktree.ts runs `git worktree remove --force`. The worktree's `node_modules` is a junction to the checkout's (`linkNodeModules`), and Git for Windows follows it and deletes the real packages. Reproduced with git 2.47.1.windows.1.

Make one commit for each.

1. Remove the link before git removes the worktree.
   - In `removeWorktree`, look at `<worktree>/node_modules` with `lstat`. If it is a link, remove only the link (`unlink`, never a recursive delete), check that it is gone, then run `git worktree remove --force`.
   - If the link cannot be removed, do not run the git command. Leave the worktree where it is and return the reason, so the caller logs it. A leftover folder is harmless.
   - No other code may delete a worktree or a `node_modules` folder. Check for any, tests included.
   - Test with real git in a temporary directory: a repository with a file in its `node_modules`, a worktree made by `prepareWorktree`, then `removeWorktree`. The file must still be there and the worktree gone. This test must fail on the old code on Windows. Test the case where the link cannot be removed too.

2. An extractor that fails because of the crew's own setup is not a broken extractor. In the rehearsal the missing package was treated as a breakage, and a paid repair was started for a correct extractor.
   - When the worker's error has the code `ERR_MODULE_NOT_FOUND` for a package (not a relative file), the round's result is a new kind, `setup_error`, not a breakage. No repair starts, the target is tried again next round, and one `for_morning_report` line a shift gives the message.
   - Before each build, check that `node_modules/zod` and `node_modules/vitest` exist in the checkout. If not, log it and skip builds for that pass, with the same single report line, instead of paying Tirion for a build whose tests cannot run.
   - Test both.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
