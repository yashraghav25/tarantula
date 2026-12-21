# tarantula

A night crew of [Omega](https://github.com/future-agi/omega) agents that collects structured data from the web, but only from sources whose terms allow it. The demo job keeps LLM token prices current. The design is in [docs/PLAN.md](docs/PLAN.md).

This repository so far holds the project skeleton and the **Gatekeeper**, which decides whether a target may be fetched at all:

- `targets.yaml`: the targets, checked against a zod schema (`src/targets.ts`).
- `src/fetch/polite.ts`: the only code that touches the network. It sends one request at a time per domain with the target's minimum delay, uses an honest user agent, sends no cookies or auth headers, and never retries a 401, 403 or 429.
- `src/gatekeeper/robots.ts`: robots.txt check per URL. A missing robots.txt counts as allowed; any other failure counts as not allowed.
- `src/gatekeeper/terms.ts`: fetches the terms page, stores its text under `state/terms/<target>/<sha256>.txt`, and pauses the target when the hash differs from the one approved in `approvals/<target>.json`.
- `src/gatekeeper/verdict.ts`: asks Tirion, read-only, whether the stored terms allow automated retrieval. Tirion runs headless as an Omega command-line subagent with the crew's own settings and key. Verdicts are cached by terms hash, so the same terms are never sent to the model twice.
- `src/gatekeeper/decide.ts`: the pure decision: `blocked`, `needs_approval`, `paused` or `cleared`. The model's verdict can block or escalate, never clear a target on its own.
- `src/night.ts`, `src/night/`: the night as an Omega durable run (see [Durability](#durability)).
- `src/inbox.ts`, `src/approve.ts`: the approval inbox.
- `src/runlog.ts`: one JSON line per step in `runs/<YYYY-MM-DD>.jsonl`.

No extractors, Builder or Keeper yet.

## Which terms we read

The Gatekeeper judges each target against one document, its `terms_url` in `targets.yaml`. A changed document is judged again on the next pass; earlier verdicts stay in the run log and in `state/verdicts/`.

| Target | Document the gate reads | Why |
| --- | --- | --- |
| `azure-retail-prices` | [Microsoft Terms of Use](https://www.microsoft.com/en-us/legal/terms-of-use) | Microsoft publishes no separate terms for the Retail Prices API, which needs no sign-in; these are the terms for its websites and their content. The page prints a per-request trace id, which is left out of the hash. |
| `aws-bedrock-price-list` | [Using the AWS Price List bulk API](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html) | AWS's own page on downloading Price List files programmatically. It used to be [aws.amazon.com/terms](https://aws.amazon.com/terms/), the terms for people browsing the AWS website, which the model read as forbidding robots; those terms are not about the Price List files. The page says the Price List API operations need IAM permission (`ListPriceLists` lists "price list references that you have permission to view"), while the offer files themselves, such as `region_index.json`, answer without credentials, which is how the crew fetches them. |
| `openai-pricing-page` | [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) | The terms for OpenAI's website and services, which forbid automatically or programmatically extracting data. |

## Run it

Needs Node.js 22.18 or later, which runs the TypeScript sources directly, and `tirion` on the `PATH` for the terms verdict.

```sh
npm install
cp .env.example .env    # set DEEPSEEK_API_KEY
npm test                # unit tests, including kill-and-resume tests of the night run
npm run night           # one Gatekeeper pass over targets.yaml; real requests, logs to runs/
npm run night:dev       # the same, logging to runs-dev/ (git-ignored)
npm run inbox           # targets waiting for a human approval
npm run approve -- azure-retail-prices --by "your name"
```

In PowerShell, quote the separator: `npm run approve '--' azure-retail-prices --by "your name"`. PowerShell drops a bare `--`, and npm then reads `--by` as its own flag.

`runs/` and `state/` are for real night shifts only. The log directory comes from `RUN_LOG_DIR` (default `runs/`) and the state directory from `STATE_DIR` (default `state/`). `npm run night:dev` sets them to `runs-dev/` and `state-dev/` through `config/dev.env`, so a daytime dev run never finishes tonight's real shift. The tests use temporary directories. `state/`, `runs-dev/` and `state-dev/` are git-ignored.

`npm run approve` writes `approvals/<target id>.json` for the terms hash of the target's last decision. It refuses a target whose last decision was `blocked`. A changed terms page pauses the target until it is approved again.

## Durability

- **The night is a durable run.** Each night is one durable run in a `FileDurableRunStore` (`state/night/runs.json`), submitted once with `DurableRunController.submitIfAbsent`. A `DurableRunWorker` claims it.
- **Recovery after a kill.** If the process is killed, the run stays `running`. The next `npm run night` waits until its heartbeat is a minute old, and the worker recovers it (`recoverStaleAfterMs`).
- **Resuming mid-graph.** A durable run restarts its agent from the top, so the agent's one tool runs the Gatekeeper graph with `AgentWorkflowRunner`. Every workflow checkpoint is saved on the durable run record before the next step starts, and a recovered run resumes from the newest one. The run log records a `recover` line and a `resume` line, saying which steps were done and which come next.
- **Tool journal.** Every step of the graph is journaled in a `FileOmegaDurableTaskJournalStore` (`state/night/journal.jsonl`). A step that finished before a kill is replayed from the journal instead of running again, even if the kill came before its checkpoint was saved. A step killed mid-call runs again; every step is safe to repeat (terms are fetched once per night, verdicts are cached).
- **No model in the durable run itself.** The durable run's agent is driven by a few lines of code, not a language model. The only model call is Tirion's verdict.
- **Store encryption.** Omega's file stores are encrypted with the key in `~/.omega/store.key`, created on first use, or with `OMEGA_STORE_KEY` if you set it.

## The crew's Tirion

The verdict runs `tirion --prompt @<file> --mode ask --format result-json --prompt-permission-mode fail-on-ask --timeout 300` through Omega's `SubagentSupervisor`, which keeps its sessions in `state/subagents/`.

- **No developer environment.** The subagent does not inherit your environment. It gets `TIRION_SETTINGS_PATH`, which points to `config/tirion-crew.toml` if you made one and otherwise to the committed `config/tirion-crew.example.toml`. It also gets `TIRION_HOME=state/tirion-home` and `DEEPSEEK_API_KEY`. It never sees your own sign-in.
- **Retry.** Exit code 75 (the provider dropped) is retried once after 30 seconds.
- **Failures.** Any other failure, or an answer that is not exactly one verdict object, means no verdict, and the target waits for a human.

## Tools used

The code was written with Tirion. It was planned and reviewed with Claude Code, which also wrote the prompts in `prompts/`.

## License

MIT, see [LICENSE](LICENSE).
