SonarQube Cloud's quality gate fails on main: "Reliability rating on new code" is C and must be A. There are two open issues, both in src/gatekeeper/terms.ts:

1. typescript:S8786, line 10 (BLOCK_TAG): "Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking." The terms text comes from pages we don't control, so a slow regex here is a real risk, not just style. Replace it with a linear approach; the file already scans linearly for dropped elements and comments, so follow that pattern.

2. typescript:S7727, line 71: "Do not pass function `dropElement` directly to `.reduce(…)`." reduce passes the index and array as extra arguments; call dropElement through an arrow function with exactly the two arguments it takes.

Fix both without changing behaviour. Add a test that feeds extractText a long hostile input (for example many unclosed `<p` tags and long attribute runs) and finishes quickly, and keep the existing tests passing. Make one commit per issue, and put the rule key in each commit message, e.g. "Fix S8786: ...". Run `npm test` and `npm run typecheck` before you finish.
