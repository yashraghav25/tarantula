SonarQube Cloud has an open incident (https://stspg.io/0czvyfbbw3q4): after a new commit is pushed to an existing pull request, Automatic Analysis may analyse an older commit, so the required check "SonarCloud Code Analysis" never appears on the new head. A fix attempt pushes exactly such a commit. The crew would then wait 15 minutes and hand a good extractor to a human. SonarQube's own workaround is to close the pull request, wait about 30 seconds and reopen it.

In src/builder/github.ts, build that workaround into the wait for checks:

- When the PR's head commit has had no "SonarCloud Code Analysis" check, or only one that is still queued, for 4 minutes since the wait began, close the PR, wait 30 seconds and reopen it. If the check is still missing 5 minutes after the reopen, do it once more. Never more than twice for each wait.
- Do this only for that check. Do not do it when the check is running or has a result, when another required check has already failed, or when the PR is not open.
- After a reopen, allow the full CHECKS_TIMEOUT_MS again from that moment. The other limits of the shift stay as they are.
- Reopening starts the `tests` workflow again, so a commit can have two runs of a check. Judge only the newest run of each required check. A check that is running again counts as not finished.
- The merge rule does not change: both required checks must pass on the PR's head commit. A missing check never counts as passed.
- Never leave a PR closed. Use the usual connection retries for both calls, and look at the PR's state before repeating one. If the crew is killed between closing and reopening, the resumed shift reopens the PR before it waits. If reopening fails, log it and hand the PR to a human as today.
- Log each reopen as agent "builder", step "checks", outcome "reopened", with the PR number and the reason, and count them in the morning report under "What broke and how it ended".
- The 4 minutes, 30 seconds and 5 minutes must be injectable, so the tests stay fast.

Test: the check appears after one reopen; after two; never; a failed `tests` check causes no reopen; a queued check causes one; a kill between closing and reopening; an old passed run beside a newer running one does not count as passed.

Mention it in one or two sentences in the README. Change nothing else. Add a comment only for a reason the code cannot show. Tests must pass on Linux as well as Windows. Run `npm test` and `npm run typecheck` before you finish, keep the SonarQube checks passing, and make one commit.
