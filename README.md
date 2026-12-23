<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo-light.svg" alt="tarantula" width="520">
  </picture>
</p>

<p align="center">
  A night crew of AI agents that builds and runs web crawlers while you sleep,<br>
  and only for sites whose terms allow it.
</p>

<p align="center">
  <a href="https://sonarcloud.io/project/overview?id=yashraghav25_tarantula"><img src="https://sonarcloud.io/api/project_badges/measure?project=yashraghav25_tarantula&metric=alert_status" alt="SonarQube quality gate"></a>
  <a href="https://github.com/yashraghav25/tarantula/actions/workflows/tests.yml"><img src="https://github.com/yashraghav25/tarantula/actions/workflows/tests.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://github.com/future-agi/omega"><img src="https://img.shields.io/badge/runs_on-Omega-2F4FE0" alt="Runs on Omega"></a>
  <a href="https://github.com/tirioncode/tirion"><img src="https://img.shields.io/badge/built_with-Tirion-0FA192" alt="Built with Tirion"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FF9A3D" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://yashraghav25.github.io/tarantula/runs/20261222-2251-morning-report.html"><img src="assets/replay.webp" alt="The night of 22 December replayed in 3D: a tarantula walks from site to site at night, building crawlers, and waves good morning at dawn" width="860"></a>
</p>

<p align="center">
  <b><a href="https://yashraghav25.github.io/tarantula/runs/20261222-2251-morning-report.html">Open the morning report</a></b> and replay the real night in 3D<br>
  <b><a href="https://youtu.be/Dzxj04lqdq4">Watch the demo video</a></b> (2:14), with the pull-the-plug test
</p>

Crawlers are dull to write, they break quietly, and it is easy to scrape a site that forbids it. With tarantula you list the sites you want in [`targets.yaml`](targets.yaml) and go to bed. The crew reads each site's terms, has Tirion write the missing crawlers, merges only what passes SonarQube and the tests, and keeps the data fresh until morning.

## The night of 22 December

One shift, 40 sites, nobody at the keyboard. Every number comes from the [run log](runs/).

| Shift | `20261222-2251` |
| --- | --- |
| **Ran** | 6.9 hours, 22:51 to 05:47, without a restart |
| **Terms read** | 40 sites: 32 allowed, 5 said no, 3 unclear and skipped |
| **Crawlers built** | 25 built, 24 merged, 2 of them on the second version |
| **Data saved** | 36,353 rows from 31 sites, in 10 rounds, merged as [#33](https://github.com/yashraghav25/tarantula/pull/33) |
| **Model cost** | $0.22 |

It was not a perfect night. [#16](https://github.com/yashraghav25/tarantula/pull/16) failed its tests and still needs a person, and Azure turned the crew away with HTTP 429 in the last round. Both are in the morning report ([3D](https://yashraghav25.github.io/tarantula/runs/20261222-2251-morning-report.html), [plain text](runs/20261222-2251-morning-report.md)).

<details>
<summary>Notes on the numbers</summary>

- Each date gets a full set of rows, so a site collected before and after midnight counts twice.
- The first 33 lines of [`runs/2026-12-22.jsonl`](runs/2026-12-22.jsonl) belong to an earlier shift, `20261222-1308`, that was stopped.
- Five more crawlers ([#1](https://github.com/yashraghav25/tarantula/pull/1), [#2](https://github.com/yashraghav25/tarantula/pull/2), [#5](https://github.com/yashraghav25/tarantula/pull/5), [#6](https://github.com/yashraghav25/tarantula/pull/6), [#7](https://github.com/yashraghav25/tarantula/pull/7)) were merged by the crew in rehearsals before that night.
- The crew wrote the plain text report at the end of the shift. The 3D page was added the next day and reads the same log: `npm run report -- 20261222-2251` writes it again. Later shifts write both.

</details>

## How it works

```mermaid
flowchart LR
  G[Gatekeeper] -- allowed --> B["Builder<br>and Tirion"]
  G -- no --> S[Left alone]
  B --> C["SonarQube<br>and tests"]
  C -- fail --> B
  C -- pass --> K[Keeper]
  K -- breaks --> B
  K --> R["Morning<br>report"]
```

| Agent | What it does |
| --- | --- |
| **Gatekeeper** | Reads robots.txt and the terms, and has Tirion judge them. Code checks that the quoted sentence really is in the terms before a site is cleared. |
| **Builder** | Gives Tirion a saved page and a sandboxed worktree, then opens a pull request. It merges only when both required checks pass. |
| **Keeper** | Collects every 45 minutes, one polite request at a time. It checks each row and sends a broken crawler back to the Builder. |
| **Reporter** | Writes the morning report. It is plain code, not a model, so it cannot claim what the log does not show. |

The whole shift is one [Omega](https://github.com/future-agi/omega) durable run. Finished steps are journaled, so a killed shift carries on where it stopped, and an Omega budget ledger caps what it may spend. [docs/DESIGN.md](docs/DESIGN.md) covers every rule and failure case.

## Pull the plug yourself

This needs [Node.js](https://nodejs.org) 22.18 or later, `tirion` on your `PATH` and a DeepSeek key. It does not touch GitHub.

```sh
git clone https://github.com/yashraghav25/tarantula.git
cd tarantula
npm install
cp .env.example .env    # then set DEEPSEEK_API_KEY in it
npm run night:dev       # the Gatekeeper reads the terms of all 40 sites
```

Watch the log in a second terminal:

```sh
# bash
tail -f runs-dev/$(date +%F).jsonl | grep --line-buffered -E '"step":"(decide|recover|resume)"'
```

```powershell
# PowerShell
Get-Content "runs-dev/$(Get-Date -Format yyyy-MM-dd).jsonl" -Wait | Select-String '"step":"(decide|recover|resume)"'
```

1. After a few `decide` lines, close the first terminal or kill the process.
2. Run `npm run night:dev` again.
3. Within about two minutes the log shows `recover`, then `resume` with the steps already done. The remaining sites follow, and none is decided twice.

A finished night does not run again on the same date. For another try, set `STATE_DIR` to a new folder such as `state-dev/try2`.

## Run it on your own sites

Fork the repository, then replace the entries in `targets.yaml`:

```yaml
targets:
  - id: frankfurter-rates
    kind: api
    url: "https://api.frankfurter.dev/v1/latest?base=USD"
    terms_url: "https://frankfurter.dev/"
    fields: [base, currency, rate, rate_date, source_url, seen_date]
    number_fields: [rate]
    min_delay_seconds: 10
    refresh: daily
```

A shift opens and merges pull requests, so it also needs:

- `git`, and `gh` signed in with permission to push and merge
- a SonarQube Cloud project for your fork, with its key in [`src/builder/sonar.ts`](src/builder/sonar.ts)
- `SonarCloud Code Analysis` and `tests` as required checks on `main`
- your own address in the user agent in [`src/fetch/polite.ts`](src/fetch/polite.ts)

```sh
npm run shift           # 7 hours and at most $2 unless SHIFT_HOURS and SHIFT_BUDGET_USD say otherwise
```

## What SonarQube caught

| Finding | What changed |
| --- | --- |
| An id passed to `npm run approve` could write outside its folder (`S8707`) | Ids are checked and every path is confined to its directory ([06f2326](https://github.com/yashraghav25/tarantula/commit/06f2326)) |
| A regular expression that a hostile terms page could stall (`S8786`) | A linear scan, tested on hostile input ([f5850d6](https://github.com/yashraghav25/tarantula/commit/f5850d6)) |
| Install scripts of dependencies ran in CI (`S6505`) | `npm ci --ignore-scripts` ([8f66b69](https://github.com/yashraghav25/tarantula/commit/8f66b69)) |
| A crawler written overnight repeated existing code | Blocked until Tirion reworked it, with nobody awake ([#31](https://github.com/yashraghav25/tarantula/pull/31)) |

## Known limits

- A model reads the terms. Code checks its quote, not its judgement, and none of this is legal advice.
- It has worked one full night so far.
- A site that refuses a request is dropped for the rest of that shift.
- Each build gets one repair. After that it waits for a person.
- The Ollama fallback for a DeepSeek outage is covered by tests but has never been needed on a real night.

## Tools used

- [Tirion](https://github.com/tirioncode/tirion) wrote the crew's code from the prompts in [`prompts/`](prompts/), and writes every crawler during a shift.
- [Omega](https://github.com/future-agi/omega) runs the agents.
- [SonarQube Cloud](https://sonarcloud.io/project/overview?id=yashraghav25_tarantula) checks every pull request.
- [Claude Code](https://claude.com/claude-code) was used to plan, write the prompts and review, and made the 3D report page, the logo and this README.
- [FFmpeg](https://ffmpeg.org) and [Qwen3-TTS](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice) were used for the demo video and its voice-over.

## License

[MIT](LICENSE)
