# Morning report: shift 20261222-2251

The shift ran 6.9 hours, from 2026-12-22 22:51 to 2026-12-23 05:47 (planned: 7.0 hours). It checked 40 sources: 32 cleared, 5 refused by robots.txt or their terms, 3 skipped. 1 source refused our requests during the night. The Builder finished 25 builds and merged 24 (2 after a fix attempt). The Keeper ran 10 rounds and collected 36353 rows from 31 sources. Model calls cost $0.22.

## Needs you

- aws-transcribe: [PR #16](https://github.com/yashraghav25/tarantula/pull/16) is waiting for you: check "tests" did not pass (fail)
- azure-retail-prices: refused us (https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27&$skip=14000 refused us: HTTP 429); not fetched again this shift
- Skipped until a person approves their terms (`npm run inbox`): cisa-known-exploited, bank-of-canada-fx, uk-carbon-intensity

## Built tonight

- aws-bedrock-foundation-models: [PR #8](https://github.com/yashraghav25/tarantula/pull/8), first try
- noaa-solar-wind: [PR #9](https://github.com/yashraghav25/tarantula/pull/9), first try
- crossref-new-works: [PR #10](https://github.com/yashraghav25/tarantula/pull/10), first try
- models-dev-prices: [PR #11](https://github.com/yashraghav25/tarantula/pull/11), first try
- litellm-prices: [PR #12](https://github.com/yashraghav25/tarantula/pull/12), first try
- noaa-space-alerts: [PR #13](https://github.com/yashraghav25/tarantula/pull/13), first try
- federal-register-latest: [PR #14](https://github.com/yashraghav25/tarantula/pull/14), first try
- aws-polly: [PR #15](https://github.com/yashraghav25/tarantula/pull/15), first try
- aws-translate: [PR #17](https://github.com/yashraghav25/tarantula/pull/17), first try
- aws-comprehend: [PR #18](https://github.com/yashraghav25/tarantula/pull/18), first try
- aws-rekognition: [PR #19](https://github.com/yashraghav25/tarantula/pull/19), first try
- aws-textract: [PR #20](https://github.com/yashraghav25/tarantula/pull/20), first try
- aws-kendra: [PR #21](https://github.com/yashraghav25/tarantula/pull/21), first try
- aws-lambda: [PR #22](https://github.com/yashraghav25/tarantula/pull/22), first try
- frankfurter-rates: [PR #23](https://github.com/yashraghav25/tarantula/pull/23), first try
- us-treasury-debt: [PR #24](https://github.com/yashraghav25/tarantula/pull/24), first try
- us-treasury-rates: [PR #25](https://github.com/yashraghav25/tarantula/pull/25), first try
- us-treasury-exchange-rates: [PR #26](https://github.com/yashraghav25/tarantula/pull/26), first try
- openfda-food-recalls: [PR #27](https://github.com/yashraghav25/tarantula/pull/27), first try
- openfda-drug-recalls: [PR #28](https://github.com/yashraghav25/tarantula/pull/28), first try
- openfda-device-recalls: [PR #29](https://github.com/yashraghav25/tarantula/pull/29), first try
- openfda-drug-shortages: [PR #30](https://github.com/yashraghav25/tarantula/pull/30), first try
- endoflife-kubernetes: [PR #31](https://github.com/yashraghav25/tarantula/pull/31), fixed after a failed check
- nobel-prizes: [PR #32](https://github.com/yashraghav25/tarantula/pull/32), fixed after a failed check

## Refused or skipped

- openai-pricing-page: terms forbid it: "Automatically or programmatically extract data or Output (defined below)."
- hacker-news-front-page: terms forbid it: "In connection with your use of the Site you will not engage in or use any data mining, robots, scraping or similar data gathering or extraction methods."
- openrouter-models: terms forbid it: "develop, support or use software, devices, scripts, robots or any other means or processes (such as crawlers, browser plugins, add-ons or any other automated technology) to scrape or copy any information on the Site or the Services;"
- reddit-machine-learning: robots.txt: robots.txt disallows this URL for our user agent
- nws-severe-alerts: robots.txt: robots.txt disallows this URL for our user agent
- cisa-known-exploited: skipped: the model found the terms unclear; skipped tonight unless a person approves these terms
- bank-of-canada-fx: skipped: the quote does not appear in the stored terms; skipped tonight unless a person approves these terms
- uk-carbon-intensity: skipped: the model found the terms unclear; skipped tonight unless a person approves these terms
- azure-retail-prices: refused our request (https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27&$skip=14000 refused us: HTTP 429); not fetched again that shift

## What changed in the data

- azure-retail-prices: 2682 rows added
- aws-bedrock-price-list: 384 rows added
- noaa-kp-index: 126 rows added
- endoflife-nodejs: 26 rows added
- endoflife-python: 23 rows added
- endoflife-postgresql: 33 rows added
- met-museum-departments: 19 rows added
- aws-bedrock-foundation-models: 234 rows added
- noaa-solar-wind: 9 rows added
- crossref-new-works: 159 rows added
- models-dev-prices: 20624 rows added
- litellm-prices: 10510 rows added
- noaa-space-alerts: 84 rows added
- federal-register-latest: 100 rows added
- aws-polly: 5 rows added
- aws-translate: 5 rows added
- aws-comprehend: 48 rows added
- aws-rekognition: 41 rows added
- aws-textract: 66 rows added
- aws-kendra: 15 rows added
- aws-lambda: 611 rows added
- frankfurter-rates: 29 rows added
- us-treasury-debt: 30 rows added
- us-treasury-rates: 50 rows added
- us-treasury-exchange-rates: 100 rows added
- openfda-food-recalls: 49 rows added
- openfda-drug-recalls: 49 rows added
- openfda-device-recalls: 50 rows added
- openfda-drug-shortages: 50 rows added
- endoflife-kubernetes: 37 rows added
- nobel-prizes: 105 rows added
- models-dev-prices: Respan / deepseek-v4-pro: input_usd_per_1m 0.888188 → 0.87725
- models-dev-prices: Hugging Face / nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-BF16: input_usd_per_1m 0.3 → 0.25
- models-dev-prices: Hugging Face / nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-BF16: output_usd_per_1m 1.2 → 2
- models-dev-prices: Hugging Face / google/gemma-4-26B-A4B-it: input_usd_per_1m 0.08 → 0.075
- models-dev-prices: Hugging Face / google/gemma-4-26B-A4B-it: output_usd_per_1m 0.22 → 0.225
- models-dev-prices: Hugging Face / Qwen/Qwen3.6-35B-A3B: output_usd_per_1m 0.89 → 0.88
- models-dev-prices: Hugging Face / Amazon-FMR/Ergo: input_usd_per_1m 0.878 → 0.869
- models-dev-prices: Hugging Face / Amazon-FMR/Ergo: output_usd_per_1m 2.668 → 2.63
- models-dev-prices: Hugging Face / deepseek-ai/DeepSeek-V4.1-Flash-1214: input_usd_per_1m 0.035 → 0.04
- models-dev-prices: Hugging Face / deepseek-ai/DeepSeek-V4.1-Flash-1214: output_usd_per_1m 0.22 → 0.08
- models-dev-prices: Hugging Face / deepseek-ai/DeepSeek-V4-Pro: input_usd_per_1m 0.888188 → 0.814586
- models-dev-prices: Hugging Face / deepseek-ai/DeepSeek-V4-Pro: output_usd_per_1m 1.5082 → 1.5581
- models-dev-prices: NanoGPT / nvidia/nemotron-3-super-120b-a12b: input_usd_per_1m 0.05 → 0.075
- models-dev-prices: NanoGPT / nvidia/nemotron-3-super-120b-a12b: output_usd_per_1m 0.25 → 0.4
- models-dev-prices: NanoGPT / nvidia/nemotron-3-super-120b-a12b:thinking: input_usd_per_1m 0.05 → 0.075
- models-dev-prices: NanoGPT / nvidia/nemotron-3-super-120b-a12b:thinking: output_usd_per_1m 0.25 → 0.4
- models-dev-prices: NanoGPT / deepseek/deepseek-v4.1-flash-1017-abliterated:thinking: input_usd_per_1m 0.375 → 0.1875
- models-dev-prices: NanoGPT / deepseek/deepseek-v4.1-flash-1017-abliterated:thinking: output_usd_per_1m 1.5 → 0.75
- models-dev-prices: NanoGPT / deepseek/deepseek-v4.1-flash-1017-abliterated: input_usd_per_1m 0.375 → 0.1875
- models-dev-prices: NanoGPT / deepseek/deepseek-v4.1-flash-1017-abliterated: output_usd_per_1m 1.5 → 0.75
- models-dev-prices: GreenPT / kimi-k3.1-pro: input_usd_per_1m 3.762 → 2.312064
- models-dev-prices: GreenPT / kimi-k3.1-pro: output_usd_per_1m 18.81 → 11.56032
- The day's rows were committed: merged: merged; local main is up to date

## What broke and how it ended

- SonarQube Cloud's check did not appear, so the crew closed and reopened PRs 1 time: aws-bedrock-foundation-models (PR #8) 1 time.
- azure-retail-prices, round 20261222-2251-r001: the fetch failed (https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27&$skip=9000 unreachable: fetch failed (3 attempts)); the next round tried again
- azure-retail-prices, round 20261222-2251-r004: the fetch failed (https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27&$skip=6000 unreachable: fetch failed (3 attempts)); the next round tried again
- azure-retail-prices, round 20261222-2251-r006: the fetch failed (https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27&$skip=14000 unreachable: fetch failed (3 attempts)); the next round tried again
- azure-retail-prices, round 20261222-2251-r008: the fetch failed (https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27&$skip=13000 unreachable: fetch failed (3 attempts)); the next round tried again

## Quiet time

- 0 of 10 rounds found nothing new.
- At 22 of 41 heartbeats the crew was waiting for the next round with nothing to build.
