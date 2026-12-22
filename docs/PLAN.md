# tarantula: build plan

A night crew of Omega agents that collects structured data from the web, but only from sources whose terms allow it, and keeps its own extractors working. Tirion writes and repairs every extractor; nothing merges until SonarQube passes it.

Demo job: keep LLM token prices current (provider, model, region, input/output price per 1M tokens, source URL, date seen), alongside about 40 public data sources the crew collects in one unattended 7-hour run (see "The night's sources").

## Hackathon constraints that shape the design

- Tirion builds the project. Claude Code plans, writes the prompts in `prompts/`, reviews and runs checks; the README says so.
- Agents run on Omega, unattended for at least 6 hours, with a timestamped log in `runs/`.
- Pull-the-plug test: kill the process mid-job; on restart it continues from the last saved step and never repeats a finished side effect (fetch already saved, PR already opened, model call already paid for).
- SonarQube quality gate passes on `main`.

## Crew

| Agent | Kind | Job |
|---|---|---|
| Gatekeeper | code, plus Tirion in `--mode ask` | Decides whether a target may be fetched at all |
| Builder | Tirion headless | Writes or repairs one extractor per target, with a test and a saved fixture, on a branch; opens a PR |
| Keeper | code | Runs merged extractors on a schedule; validates output; sends breakages back to Builder |
| Inspector | code | Schema checks, dedupe, one citation per row, cross-check against LiteLLM |
| Reporter | code, never a model | Writes the morning report from the run log and journal: `runs/<shift id>-morning-report.md` |

### Gatekeeper rules (enforced in code, not in prompts)

1. `robots.txt` must allow the exact URL for our user agent. Checked by code.
2. The target's terms URL is declared in `targets.yaml`. Code fetches it and stores its SHA-256.
3. Tirion (`--mode ask`, read-only) reads the terms and must return JSON: `{"verdict": "allowed" | "forbidden" | "unclear", "quote": "...", "terms_url": "..."}`. A verdict without a verbatim quote that appears in the fetched terms text is treated as `unclear`.
4. `forbidden` blocks the target and the quote goes in the report. `allowed`, with its quote found word for word in tonight's terms, clears the target with no approval. `unclear` (or no verdict) is skipped tonight and goes to the approval inbox; a human approval for that exact terms hash settles it. Nothing overrides robots.txt, unreadable terms, or `forbidden`.
5. Every night the terms are re-fetched; a changed hash is judged afresh, as if there were no approval. Terms that cannot be read pause the target.
6. Hard limits for every fetch: no login or cookies, no personal data, one request at a time per domain with a minimum delay, an honest user agent naming the project, never retry around a 401/403/429 block.

The Gatekeeper decides alone: an unattended run never waits for or depends on a person. The model can clear a target, but only with an `allowed` verdict whose quote the code finds word for word in tonight's terms, and only after the code has checked robots.txt. Anything not clearly allowed is skipped.

## The night's sources

`targets.yaml` holds 40 sources in the order the Builder works through them, top first. Nothing is committed for a new source but its entry: the crew writes each extractor, its test and its fixture during the run, and the Gatekeeper decides each night whether the source may be fetched at all.

1. The three existing price sources: Azure Retail Prices, and the AWS Price List for Bedrock and Bedrock foundation models.
2. `refresh: round`, collected every Keeper round: NOAA solar wind, Crossref new works, models.dev and LiteLLM model prices, NOAA K-index and space alerts, and the Federal Register's newest documents.
3. `refresh: daily`, collected once a shift: eight AWS price lists (Polly, Transcribe, Translate, Comprehend, Rekognition, Textract, Kendra, Lambda; `us-east-1` only), Frankfurter rates, three Treasury Fiscal Data series, three openFDA recall feeds and drug shortages, four endoflife.date products, Nobel prizes and the Met's departments.
4. Further sources kept so the gate is seen working: the openai.com pricing page, Hacker News, OpenRouter, r/MachineLearning, NWS severe alerts, the CISA KEV catalog, Bank of Canada FX and UK carbon intensity. If one is cleared, the crew collects it like any other.

LiteLLM's `model_prices_and_context_window.json` is now a target (`litellm-prices`); the Inspector's cross-check against it is still to come.

## Durability

- Omega durable workflow, file-backed store under `state/` (git-ignored). Each step checkpoints before and after its side effect.
- Side effects are idempotent: before opening a PR, look for the branch and PR; before fetching, look for the saved snapshot for that target and night.
- Tirion jobs run as Omega CLI subagents (cookbook recipe 52) with their session id saved, so a killed repair resumes with `tirion --resume <id>`.

## Models

- Building, during the day: Tirion on the user's Claude plan, interactive.
- The crew at night: Tirion and Omega on a DeepSeek API key, with Ollama as the fallback. Shared budget cap of $2.
- Quota or provider failure: queue the job with a retry-after time, switch to Ollama, and record the switch in the log.

## Logs and report

- `runs/<date>.jsonl`: one line per step, with timestamp, agent, step, outcome, and cost.
- `runs/<shift id>-morning-report.md`: written by code from the run log and journal after the data PR. A few plain sentences (hours run, sources checked, cleared and refused, extractors built and merged, rows collected, money spent), then, each left out when empty: Needs you (each target once); Built tonight (PR link, first try or fixed); Refused or skipped, with the quote, the robots.txt reason, or why the terms were unclear; What changed in the data (rows per source, old and new values); What broke and how it ended, including a kill and resume; Quiet time, stated honestly.
