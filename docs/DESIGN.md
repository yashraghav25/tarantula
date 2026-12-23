# How tarantula works

The details behind the [README](../README.md): every part of the crew, what it may do, and what happens when something goes wrong. The plan it was built from is in [PLAN.md](PLAN.md).

The crew so far: the **Gatekeeper** decides whether a target may be fetched at all; the **Builder** has Tirion write and repair one extractor per target; the **Keeper** runs the merged extractors through the night. `npm run shift` runs all three, unattended.

The Gatekeeper:

- `targets.yaml`: the targets, checked against a zod schema (`src/targets.ts`).
- `src/fetch/polite.ts`: the only code that touches the network. It sends one request at a time per domain with the target's minimum delay, uses an honest user agent, sends no cookies or auth headers, and never retries a 401, 403 or 429.
- `src/gatekeeper/robots.ts`: robots.txt check per URL. A missing robots.txt counts as allowed; any other failure counts as not allowed.
- `src/gatekeeper/terms.ts`: fetches the terms page, stores its text under `state/terms/<target>/<sha256>.txt`, and marks it `changed` when the hash differs from the one approved in `approvals/<target>.json`. Changed terms are judged afresh, as if there were no approval; only terms that could not be read pause the target.
- `src/gatekeeper/verdict.ts`: asks Tirion, read-only, whether the stored terms allow automated retrieval. Tirion runs headless as an Omega command-line subagent with the crew's own settings and key. Verdicts are cached by terms hash, so the same terms are never sent to the model twice.
- `src/gatekeeper/decide.ts`: the pure decision: `blocked`, `needs_approval`, `paused` or `cleared`. The Gatekeeper decides alone, so an unattended run never waits for a person. An `allowed` verdict clears the target without an approval, but only after the code has checked that robots.txt allows the URL and that the model's quote appears word for word in tonight's terms. Anything not clearly allowed (`unclear`, a quote not found in the terms, no verdict) is `needs_approval`: the target is skipped tonight and the shift goes on. A person's approval for tonight's exact terms hash (`npm run approve`) still clears an `unclear` target. Nothing overrides robots.txt, unreadable terms, or `forbidden`.
- `src/night.ts`, `src/night/`: the night as an Omega durable run (see [Durability](#durability)).
- `src/inbox.ts`, `src/approve.ts`: the approval inbox.
- `src/runlog.ts`: one JSON line per step in `runs/<YYYY-MM-DD>.jsonl`.

The Builder, the Keeper and the shift:

- `src/extractors/<target id>.ts`: one `extract` function per cleared target, turning the fetched bodies into rows of the target's `fields`, plus `source_url` and `seen_date`. Extractors never fetch. `src/extractors/contract.ts` is the contract and the zod row check; each extractor has a test in `test/extractors/` against saved real responses in `test/fixtures/<target id>/`. `src/extractors/shared/` holds code several extractors use, such as reading AWS Price List offer files (`shared/aws-price-list.ts`); nothing there is a target's extractor, and the ids `shared` and `contract` are reserved. The Builder's prompt tells Tirion to reuse and extend it rather than copy code, since the quality gate fails a PR with more than 3% duplicated new lines.
- `src/keeper/`, `src/shift/keeper-round.ts`: fetch every page through `polite.ts` (following `NextPageLink` for Azure and the region index for AWS, per the `follow` rule in `targets.yaml`), extract, validate, compare with the last good round, save the rows. Each extraction runs in its own worker thread (`src/keeper/extract-run.ts`), which has its own module cache, so an extractor and the `shared/` files it imports always run as they are on disk, even after the crew merged a change to them earlier in the same shift. The worker is stopped after 60 seconds; a timeout, a failed import or an exception is an `extractor_exception` breakage, and nothing an extractor does can stop the shift. Where the shift only needs to know whether an extractor exists, it checks the file without importing it.
- `src/builder/`: Tirion in build mode on a `crew/<target id>-<YYYYMMDD-HHmm>` worktree, then the tests, a PR, the required checks and a scoped squash merge. A worktree's `node_modules` is a junction to the checkout's. Git for Windows follows it on `git worktree remove --force` and deletes the real packages, so `removeWorktree` unlinks the junction alone first and checks it is gone. If the link cannot be removed, git is not run: the worktree stays and the reason is logged. Nothing else deletes a worktree or a `node_modules` folder.
- `src/crew/models.ts`: the shift's model budget and the Ollama fallback.
- `src/shift.ts`, `src/shift/`: the shift as one Omega durable run.

No Inspector yet. The Reporter is code, not a model: `src/shift/morning-report.ts` writes the morning report from the run log and the shift's journal (see The shift).

## Which terms we read

The Gatekeeper judges each target against one document, its `terms_url` in `targets.yaml`. A changed document is judged again on the next pass; earlier verdicts stay in the run log and in `state/verdicts/`.

| Target | Document the gate reads | Why |
| --- | --- | --- |
| `azure-retail-prices` | [Microsoft Terms of Use](https://www.microsoft.com/en-us/legal/terms-of-use) | Microsoft publishes no separate terms for the Retail Prices API, which needs no sign-in; these are the terms for its websites and their content. The page prints a per-request trace id, which is left out of the hash. |
| `aws-bedrock-price-list` | [Using the AWS Price List bulk API](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html) | AWS's own page on downloading Price List files programmatically. It used to be [aws.amazon.com/terms](https://aws.amazon.com/terms/), the terms for people browsing the AWS website, which the model read as forbidding robots; those terms are not about the Price List files. The page says the Price List API operations need IAM permission (`ListPriceLists` lists "price list references that you have permission to view"), while the offer files themselves, such as `region_index.json`, answer without credentials, which is how the crew fetches them. |
| `aws-bedrock-foundation-models` | [Using the AWS Price List bulk API](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html) | The same kind of offer files as `aws-bedrock-price-list` (the `AmazonBedrockFoundationModels` price list, with the models the `AmazonBedrock` list leaves out, such as OpenAI and Cohere), so the same page governs them. The crew wrote its extractor in the shift of 22 December. |
| `openai-pricing-page` | [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) | The terms for OpenAI's website and services. |

## The night's sources

`targets.yaml` lists 40 sources, all collected through the same path once the Gatekeeper clears them. The Builder writes missing extractors from the top of the list down, so the order is the night's priority. A new source is added without an extractor, fixture or approval: the crew writes the extractor during a shift. Every new source is `kind: api` with `min_delay_seconds: 10`; number fields are listed in `number_fields`. Some sources are in the list so the gate is seen working: whatever the Gatekeeper decides about them is in the run log and the morning report.

| Target | Refresh | Data | Terms document |
| --- | --- | --- | --- |
| `azure-retail-prices` | round | Azure Retail Prices API, Foundry Models | Microsoft Terms of Use |
| `aws-bedrock-price-list` | round | AWS Price List, `AmazonBedrock` | Using the AWS Price List bulk API |
| `aws-bedrock-foundation-models` | round | AWS Price List, `AmazonBedrockFoundationModels` | Using the AWS Price List bulk API |
| `noaa-solar-wind` | round | NOAA SWPC solar wind speed | weather.gov disclaimer |
| `crossref-new-works` | round | Crossref, the 20 newest works | Crossref REST API documentation |
| `models-dev-prices` | round | models.dev model prices | models.dev LICENSE |
| `litellm-prices` | round | LiteLLM `model_prices_and_context_window.json` | LiteLLM LICENSE |
| `noaa-kp-index` | round | NOAA planetary K-index | weather.gov disclaimer |
| `noaa-space-alerts` | round | NOAA space weather alerts | weather.gov disclaimer |
| `federal-register-latest` | round | Federal Register, the 50 newest documents | Federal Register REST API page |
| `aws-polly`, `aws-transcribe`, `aws-translate`, `aws-comprehend`, `aws-rekognition`, `aws-textract`, `aws-kendra`, `aws-lambda` | daily | AWS Price List offer files, `us-east-1` only | Using the AWS Price List bulk API |
| `frankfurter-rates` | daily | Frankfurter, latest rates against USD | frankfurter.dev |
| `us-treasury-debt`, `us-treasury-rates`, `us-treasury-exchange-rates` | daily | Treasury Fiscal Data: debt to the penny, average interest rates, rates of exchange | Fiscal Data API documentation |
| `openfda-food-recalls`, `openfda-drug-recalls`, `openfda-device-recalls` | daily | openFDA enforcement reports, 50 newest | openFDA terms |
| `openfda-drug-shortages` | daily | openFDA drug shortages | openFDA terms |
| `endoflife-nodejs`, `endoflife-python`, `endoflife-postgresql`, `endoflife-kubernetes` | daily | endoflife.date release cycles | endoflife.date LICENSE |
| `nobel-prizes` | daily | Nobel Prize API, 50 newest prizes | Nobel Prize API terms of use |
| `met-museum-departments` | daily | The Met collection API, departments | metmuseum.github.io |
| `openai-pricing-page` | daily | openai.com API pricing page | OpenAI Terms of Use |
| `hacker-news-front-page` | daily | Hacker News front page (Algolia API) | Y Combinator legal |
| `openrouter-models` | daily | OpenRouter model list | OpenRouter terms |
| `reddit-machine-learning` | daily | r/MachineLearning listing | Reddit user agreement |
| `nws-severe-alerts` | daily | National Weather Service active severe alerts | weather.gov disclaimer |
| `cisa-known-exploited` | daily | CISA Known Exploited Vulnerabilities catalog | CISA catalog page |
| `bank-of-canada-fx` | daily | Bank of Canada daily exchange rates | Bank of Canada terms |
| `uk-carbon-intensity` | daily | National Grid regional carbon intensity | Carbon Intensity API page |

## Commands

Needs Node.js 22.18 or later, which runs the TypeScript sources directly, and `tirion` on the `PATH` for the terms verdict.

```sh
npm install
cp .env.example .env    # set DEEPSEEK_API_KEY
npm test                # unit tests, including kill-and-resume tests of the night run
npm run night           # one Gatekeeper pass over targets.yaml; real requests, logs to runs/
npm run night:dev       # the same, logging to runs-dev/ (git-ignored)
npm run inbox           # targets skipped until a person approves their terms
npm run approve -- azure-retail-prices --by "your name"
npm run shift           # the night shift: SHIFT_HOURS (default 7), logs to runs/
npm run shift:dev       # the same on state-dev/ and runs-dev/
npm run report -- 20261222-2251   # write a shift's report page again from its run log
```

The shift also needs `git`, and `gh` signed in to this repository's GitHub with permission to push branches, open, label and merge PRs. Push your local `main` first: the Builder branches from it and fast-forwards it after a merge.

In PowerShell, quote the separator: `npm run approve '--' azure-retail-prices --by "your name"`. PowerShell drops a bare `--`, and npm then reads `--by` as its own flag.

`runs/` and `state/` are for real night shifts only. The log directory comes from `RUN_LOG_DIR` (default `runs/`) and the state directory from `STATE_DIR` (default `state/`). `npm run night:dev` sets them to `runs-dev/` and `state-dev/` through `config/dev.env`, so a daytime dev run never finishes tonight's real shift. The tests use temporary directories. `state/`, `runs-dev/` and `state-dev/` are git-ignored.

`npm run approve` writes `approvals/<target id>.json` for the terms hash of the target's last decision. It refuses a target whose last decision was `blocked`. An approval only counts for that exact hash: when the terms page changes, the new terms are judged afresh and the old approval counts for nothing.

## Durability

- **The shift is a durable run too.** `npm run shift` is one durable run in `state/shift/runs.json`; every side effect inside it is an Omega durable-task activity (`runOmegaDurableTaskEpoch`) in `state/shift/journal.jsonl`, replayed from the journal once it has succeeded.
- **The night is a durable run.** Each night is one durable run in a `FileDurableRunStore` (`state/night/runs.json`), submitted once with `DurableRunController.submitIfAbsent`. A `DurableRunWorker` claims it.
- **Recovery after a kill.** If the process is killed, the run stays `running`. The next `npm run night` waits until its heartbeat is a minute old, and the worker recovers it (`recoverStaleAfterMs`).
- **Resuming mid-graph.** A durable run restarts its agent from the top, so the agent's one tool runs the Gatekeeper graph with `AgentWorkflowRunner`. A workflow checkpoint is saved before each next step starts, and a recovered run resumes from the newest one. The run log records a `recover` line and a `resume` line, saying which steps were done and which come next.
- **One checkpoint per night.** Only the newest workflow checkpoint is kept, in `state/night/checkpoint-<night>.json`, written to a temporary file and renamed over the old one, so a kill at any moment leaves the last complete checkpoint. The durable run record keeps what Omega needs to recover it, plus a small `workflow` entry (night, workflow run id, superstep, phase), never the checkpoint itself. The entry is updated at most once a second and always for the last checkpoint. It used to hold every checkpoint, which made `runs.json` grow with the square of the number of targets: 65 MB for 40 targets. If the checkpoint file is missing or unreadable, the graph starts again; a `checkpoint` / `unreadable` line says why when the file is there but cannot be used. The checkpoint file is plain JSON, not encrypted: it holds robots answers, terms hashes, verdicts and decisions, all of which are in the run log too.
- **Step limit.** The graph is sequential: 4 steps per target plus an input and an output step, each in a superstep of its own. The runner's `maxSupersteps` is that number of steps plus a margin of 8, so it grows with `targets.yaml` (Omega's default of 64 stopped a pass after 15 targets). When a pass fails, the night's `finish` line gives the real reason, such as the step limit, in `reason`.
- **Tool journal.** Every step of the graph is journaled in a `FileOmegaDurableTaskJournalStore` (`state/night/journal.jsonl`). A step that finished before a kill is replayed from the journal instead of running again, even if the kill came before its checkpoint was saved or the checkpoint file was lost. Omega keys a journaled step by a lineage id kept in the run's checkpoints, so the night's graph always starts from Omega's own entry checkpoint with a lineage fixed for that night; a start without a checkpoint therefore replays every step that finished. A step killed mid-call runs again; every step is safe to repeat (terms are fetched once per night, verdicts are cached).
- **No model in the durable run itself.** The durable run's agent is driven by a few lines of code, not a language model. The only model call is Tirion's verdict.
- **Store encryption.** Omega's file stores are encrypted with the key in `~/.omega/store.key`, created on first use, or with `OMEGA_STORE_KEY` if you set it.

## The shift

`npm run shift` runs the Gatekeeper, then one loop until the end of the shift, then the data PR, then the morning report. Each pass of the loop chooses one thing, journaled before it is acted on so a killed shift replays the same order: the Keeper round that is due; otherwise the next cleared target (in `targets.yaml` order) that has no extractor and was not tried this shift; otherwise a wait until the next round. A build is never interrupted: a round that comes due meanwhile runs as soon as it ends, and is `missed` only if the next one is due by then. No build, first try or repair, starts in the last 40 minutes; each target not reached is logged once as `for_morning_report`. With about 40 sources in `targets.yaml`, the night is shared: the round sources are collected every 45 minutes from the start, while the Builder works down the list between rounds, and each `daily` source is collected once its extractor is on main. The parts:

1. **Gatekeeper.** The night's pass (`runNight`), with its model calls under the shift's budget. Only targets whose decision tonight is `cleared` go on; a decision from an earlier night never counts. A pass that ends `failed` is run once more, resuming from its newest checkpoint, so nothing already decided is fetched or asked again. If it fails again, the shift goes on with the targets cleared so far and logs one `for_morning_report` line naming the targets with no decision tonight.
2. **Builder.** For a cleared target without an extractor, the Keeper fetches a fixture, and Tirion writes `src/extractors/<id>.ts` and its test in a worktree of a `crew/<id>-<YYYYMMDD-HHmm>` branch, never on main. The Builder runs the extractor tests there (`test/extractors` only, on the first try and on the fix attempt: seconds, where the whole suite takes 2 to 3 minutes; a build can change only `src/extractors/` and `test/`, and the required `tests` check runs the whole suite on the PR's head commit before anything merges); if they pass, it pushes the branch and opens a PR labelled `night-crew`, after checking that the branch has no PR yet. It waits up to 15 minutes for the checks "SonarCloud Code Analysis" and `tests` (`.github/workflows/tests.yml`), and squash-merges only when both pass and the PR touches nothing outside `src/extractors/` and `test/`. Each build gets one fix attempt: when the worktree's tests fail, or a required check fails on the PR, Tirion runs once more in the same worktree and branch, in a new session, with the evidence (the end of the test output; for SonarQube, the failed gate conditions and the PR's open issues with file, line and message, read without credentials through polite.ts from SonarQube Cloud's public API for project `yashraghav25_tarantula`; failing that, the check's name). The Builder then tests, commits, pushes and waits again, judging only checks that belong to the new head commit. Because SonarQube Cloud may analyse an older commit after a push to an open PR ([incident](https://stspg.io/0czvyfbbw3q4)), a PR whose head has had no "SonarCloud Code Analysis" check, or only a queued one, for 4 minutes is closed, reopened 30 seconds later, and given the full 15 minutes again, at most twice per wait (the second time after 5 more minutes); only the newest run of each check counts, and a PR the crew closed is always reopened, also after a kill. There is no fix attempt when the budget is spent, when Tirion itself failed, when the checks timed out, or in the last 40 minutes. Otherwise, or when the fix attempt does not pass either, the PR stays open with the `needs-human` label and a comment saying why.
3. **Keeper rounds.** Every 45 minutes until the end, for each cleared target with an extractor: fetch, extract, validate, save. Rows go to `<state>/data/<id>/<YYYY-MM-DD>.jsonl`: the whole set on a day's first good round, then only rows that changed. A round where nothing changed is logged `quiet`. Two optional settings per target in `targets.yaml`:
   - `refresh: round | daily` (default `round`). A `daily` target is collected in the first round after its extractor is on main, and not again that shift once a round has succeeded: fetching data that changes once a day every 45 minutes is pointless and impolite. Later rounds list it as `daily_done`, which counts as quiet.
   - `number_fields: [..]` (default none): names from `fields` whose values must be finite numbers. `_usd_per_1m` fields keep their rule (non-negative numbers), every other field is a non-empty string, and a name not in `fields` is a schema error. The Builder's prompt names them.
4. **Data PR.** At the end, the day's files are committed to `data/` on the shift's own branch `crew/data-<YYYYMMDD-HHmm>` (its start time) through the same PR path, allowed to touch `data/` only.
5. **Morning report.** Last, code (never a model) writes `<run log dir>/<shift id>-morning-report.md` from the run log and the shift's journal only, so it claims nothing the log does not show. It opens with a few plain sentences (hours run, sources checked, cleared and refused, extractors built and merged, rows collected, money spent), then short sections, each left out when empty: Needs you (each target once; a PR left for a person with its link and reason); Built tonight (target, PR link, first try or fixed); Refused or skipped, with the quote, the robots.txt reason, or why the terms were unclear; What changed in the data (rows added per source, and the old and new value of each changed number, such as a price, which the Keeper logs with each round); What broke and how it ended, including when a killed shift was resumed and which steps were replayed or ran again; Quiet time. Beside it goes the same night as a web page, `<shift id>-morning-report.html` (`src/report/`): one file with no library and no network requests, read from the same run log, with the night replayed in 3D.

What goes wrong, and what happens:

| Event | What the shift does |
| --- | --- |
| An extractor throws, a row fails zod, or the row count falls by more than half | A breakage: the Builder repairs the extractor with the round's pages as the fixture and the failing check as evidence. One repair per target per shift; a second breakage, or a breakage in the last 40 minutes (no repair starts then), stops that target and is logged `for_morning_report`. |
| A target refuses us (401, 403, 429) | Logged as a breakage and the target is not fetched again this shift. It is not sent to the Builder: a server refusing us is not an extractor bug, and the crew never retries around a block. Logged `for_morning_report`. |
| Any other fetch failure | Logged `fetch_failed`; the next round tries again. |
| An extractor cannot find a package it imports (`ERR_MODULE_NOT_FOUND` for a package, not a relative file) | The crew's own setup, not a broken extractor: the round logs `setup_error`, no repair starts, and the next round tries the target again. One `for_morning_report` line per shift gives the message. |
| The checkout's `node_modules` lacks `zod` or `vitest` | Before each build, first try or repair, the shift checks. If either is missing it logs it and builds nothing that pass, so Tirion is not paid for a build whose tests cannot run. The same single report line says so. |
| A build fails, or its PR needs a person | Logged `for_morning_report`; the shift goes on. |
| GitHub drops a connection (on some networks one attempt in three) | Every `git push`, `git fetch` and `gh` call that could not connect is tried again, up to 10 attempts, waiting 5 s, 10 s, 20 s, then 30 s before each of the rest. A call that changes something on GitHub (opening or merging a PR) first looks whether the dropped attempt landed, and is repeated only if it did not. An answer from GitHub (a refusal, a conflict, a failed check) is never retried. |
| A merge lands but local `main` cannot fast-forward | Before the next build and before the next round, the shift tries again (a journaled step, so a restart replays it), so the merged extractor is collected later that night. If `main` never catches up, one `for_morning_report` line says so. |
| The model budget (`SHIFT_BUDGET_USD`, default $2) would be exceeded by the next call | No more model calls this shift (verdicts or builds); Keeper rounds go on. Once a build ends with `budget_reached`, the shift chooses no more builds, first try or repair: no fixture is fetched and no worktree made only to be refused. The targets not built are logged in one `for_morning_report` line with the reason, and a target that breaks afterwards is stopped instead of repaired. |
| DeepSeek fails twice in a row with a provider error | The crew's Tirion switches to `OLLAMA_MODEL` for the rest of the shift (profile `crew_ollama` in the crew settings), and the switch is logged. Without `OLLAMA_MODEL` it logs `no_fallback`. |
| The process is killed | The next `npm run shift` recovers the shift once its heartbeat is a minute old and resumes it: finished fetches, Tirion calls, pushes, PRs and merges are replayed from the journal, not repeated. A build Tirion was in the middle of continues its session with `--resume <session id>`. |
| The process crashes or is stopped | An `exit` line says how, before it exits. |

The shift writes a `heartbeat` line every 10 minutes, whatever it is doing.

The budget is enforced with Omega's spend budget ledger: each Tirion call reserves its cap ($0.15) before it starts and is settled with the cost Tirion reports. A call whose full cap no longer fits is not made.

## The crew's Tirion

The verdict runs `tirion --prompt @<file> --mode ask --format result-json --prompt-permission-mode fail-on-ask --timeout 300` through Omega's `SubagentSupervisor`, which keeps its sessions in `state/subagents/`.

- **No developer environment.** The subagent does not inherit your environment. It gets `TIRION_SETTINGS_PATH`, which points to `config/tirion-crew.toml` if you made one and otherwise to the committed `config/tirion-crew.example.toml`. It also gets `TIRION_HOME=state/tirion-home`, `DEEPSEEK_API_KEY`, and `LOCALAPPDATA`, which Tirion's Windows shell sandbox needs to start. It never sees your own sign-in.
- **Retry.** Exit code 75 (the provider dropped) is retried once after 30 seconds.
- **Failures.** Any other failure, or an answer that is not exactly one verdict object, means no verdict, and the target waits for a human.
- **Builds.** The Builder runs `tirion --prompt @.crew/prompt.md --mode build --format result-json --prompt-permission-mode allow-and-record --shell-sandbox required --timeout 900 --session-id <id>` in the worktree, with the same environment, under its own supervisor (`state/subagents/builder-sessions.json`). The session id is chosen before the first launch and kept in the shift's journal. The 15-minute timeout, like the 15-minute wait for checks and the $0.15 cap per call, keeps one stuck build from eating the night. The prompt tells Tirion to work inside the sandbox, never to ask for a command outside it, and to run its test as `npx vitest run --configLoader native <test file>`, which writes nothing to `node_modules/.vite-temp` (outside the worktree, since node_modules is a junction).
- **Why the two modes differ.** Reading terms never needs an approval, so the verdict stays on `fail-on-ask`: any ask ends it. A build must run commands Tirion cannot analyse, such as a short inline script that inspects a fixture, and with `fail-on-ask` the first one ended the run. So a build allows and records those asks instead, but only inside a required shell sandbox that confines writes to the worktree. It gets no `--allow-network`: a build has no reason to use the network.
- **Cost.** `cost_usd` on a Tirion line is the cost Tirion reports, and 0 when the call failed before the provider answered.
