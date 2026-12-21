SonarQube Cloud's quality gate fails on main again: "Security rating on new code" is C and must be A. There are three open issues, all rule tssecurity:S8707, "Path Traversal via faulty LLM-supplied CLI arguments":

- src/approve.ts lines 32 and 33
- src/gatekeeper/decisions.ts line 34

The cause is real: the target id from `npm run approve -- <target id>` goes straight into `join(approvalsDir, `${targetId}.json`)` and `join(stateDir, "decisions", ...)`, so an id like `../../somewhere` writes or reads outside approvals/ and state/. The crew itself (Tirion included) can run this command, so treat the argument as untrusted.

Fix it at the boundary, once:
1. In src/targets.ts, restrict target ids in the schema to a safe pattern (lowercase letters, digits and hyphens, 1 to 64 characters), so a bad id in targets.yaml fails to load.
2. In approve.ts, refuse any target id that is not one of the ids in targets.yaml, before any path is built.
3. Add one helper that builds a file path for a target id inside a given directory and refuses (throws) when the id does not match the pattern or the resolved path is not inside that directory. Use it in approve.ts, decisions.ts and every other place that builds a path from a target id (terms, verdicts, approvals).
4. Tests: `approve` with `../x`, an absolute path and an unknown id are all refused and write nothing.

Also, one problem I found reviewing prompt 02: `npm run night:dev` uses the same state/ as `npm run night`. A dev run during the day finishes "tonight's" durable run, so the real shift that evening is skipped as already finished. Read the state directory from `STATE_DIR` (default `state`), set `STATE_DIR=state-dev` in config/dev.env, and git-ignore state-dev/. Also delete the leftover state/proto/ directory.

One commit per change; put the rule key in the security fix's commit message. Run `npm test` and `npm run typecheck` before you finish.
