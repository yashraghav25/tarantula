Prompt 04 is done. Now give the crew its night's work, a way to recover from a failed check, and the morning report. Four changes. Make one commit for each.

1. Shared extractor code. The quality gate fails a PR with more than 3% duplicated new lines, and many of the coming extractors are alike.
   - Move what any AWS Price List offer file needs (the offer schemas, and going from products to their on-demand price dimensions) out of src/extractors/aws-bedrock-price-list.ts into src/extractors/shared/aws-price-list.ts, with a test. The Bedrock extractor uses it and returns exactly the rows it returns now.
   - In src/builder/prompt.ts, tell Tirion to look in src/extractors/shared/ and at the existing extractors first; to use a shared helper instead of copying code; and that it may add or extend a file in src/extractors/shared/ when a similar extractor exists, as long as every existing test still passes. Its test file must not copy blocks from other tests either.
   - Also tell it: a record with no value for one of the fields is left out, and a value is never invented.
   - Nothing in src/extractors/shared/ is a target's extractor.

2. One fix attempt for each build. Today a build whose tests or checks fail is given up.
   - When the worktree's tests fail, or a required check fails on the PR, run Tirion once more in the same worktree and branch with the evidence, then test, commit, push and wait for the checks again. One such attempt per build, then `failed` or `needs_human` as now. Merge rules do not change.
   - Evidence for tests: the end of the test output. Evidence for SonarQube: the failed gate conditions and the PR's open issues with file, line and message, from the public API (`https://sonarcloud.io/api/qualitygates/project_status` and `/api/issues/search`, for project `yashraghav25_tarantula` with the PR number), fetched through polite.ts without credentials. If it cannot be read, use the check's name.
   - After the second push, judge only checks that belong to the new head commit. The old commit's results must never count.
   - No fix attempt when the budget is reached, when Tirion itself failed, when the checks timed out, or in the last 40 minutes.
   - Every new side effect is a journaled step. Test with the fake GitHub: a red gate fixed on the second try and merged; red twice, left for a human; stale checks ignored; a kill between the second push and its checks.

3. The morning report. At the end of the shift, after the data PR, the crew writes `runs/<shift id>-morning-report.md` in the run log's directory, from the run log and journal only. Code writes it, not a model.
   - Someone should understand the night in one minute. Start with a few plain sentences: hours run, sources checked, cleared and refused, extractors built and merged, rows collected, money spent.
   - Then short sections, each left out when empty: Needs you; Built tonight (target, PR link, first try or fixed); Refused, with the quote or robots.txt reason; What changed in the data (rows added per source, and for prices the old and new value); What broke and how it ended; Quiet time, stated honestly.
   - Never claim something the log does not show. If the shift was killed and resumed, say when and what was resumed.
   - Test it against a saved log with a merge, a fix, a refusal, a failure, a price change and a resume.

4. The night's sources. Rewrite targets.yaml in the order below, because the Builder works from the top. Keep the existing entries as they are, apart from their position. Write no extractor, fixture or approval for the new ones: the crew does that during the run. All have `kind: api` and `min_delay_seconds: 10`. `*` marks a number field. The Keeper adds source_url and seen_date, so list those in `fields` as the existing targets do.

Existing: azure-retail-prices, aws-bedrock-price-list, aws-bedrock-foundation-models.

`refresh: round`:
- noaa-solar-wind: https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json ; terms https://www.weather.gov/disclaimer ; observed_at, speed_km_s*
- crossref-new-works: https://api.crossref.org/works?rows=20&sort=created&order=desc&select=DOI,title,publisher,type,created ; terms https://www.crossref.org/documentation/retrieve-metadata/rest-api/ ; doi, title, publisher, type, created_at
- models-dev-prices: https://models.dev/api.json ; terms https://raw.githubusercontent.com/sst/models.dev/dev/LICENSE ; provider, model, input_usd_per_1m, output_usd_per_1m
- litellm-prices: https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json ; terms https://raw.githubusercontent.com/BerriAI/litellm/main/LICENSE ; provider, model, input_usd_per_1m, output_usd_per_1m
- noaa-kp-index: https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json ; terms https://www.weather.gov/disclaimer ; observed_at, kp*, station_count*
- noaa-space-alerts: https://services.swpc.noaa.gov/products/alerts.json ; same terms ; product_id, issued_at, message
- federal-register-latest: https://www.federalregister.gov/api/v1/documents.json?per_page=50&order=newest ; terms https://www.federalregister.gov/reader-aids/developer-resources/rest-api ; document_number, title, type, publication_date, document_url

`refresh: daily`:
- AWS price lists. url https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<offer>/current/region_index.json ; terms and `follow` as aws-bedrock-price-list, but `only: [us-east-1]` and `max_pages: 2` ; service, sku, region, usage_type, unit, description, price_usd*. Ids and offers: aws-polly AmazonPolly, aws-transcribe transcribe, aws-translate translate, aws-comprehend comprehend, aws-rekognition AmazonRekognition, aws-textract AmazonTextract, aws-kendra AmazonKendra, aws-lambda AWSLambda.
- frankfurter-rates: https://api.frankfurter.dev/v1/latest?base=USD ; terms https://frankfurter.dev/ ; base, currency, rate*, rate_date
- The three us-treasury targets use https://api.fiscaldata.treasury.gov/services/api/fiscal_service + the path ; terms https://fiscaldata.treasury.gov/api-documentation/
  - us-treasury-debt: /v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=30 ; record_date, total_debt_usd*
  - us-treasury-rates: /v2/accounting/od/avg_interest_rates?sort=-record_date&page%5Bsize%5D=50 ; record_date, security_type, security, average_rate_percent*
  - us-treasury-exchange-rates: /v1/accounting/od/rates_of_exchange?sort=-record_date&page%5Bsize%5D=100 ; record_date, country, currency, exchange_rate*
- The three recall targets: https://api.fda.gov/<path>/enforcement.json?sort=report_date:desc&limit=50 ; terms https://open.fda.gov/terms/ ; recall_number, classification, status, recalling_firm, product_description, report_date. Ids and paths: openfda-food-recalls food, openfda-drug-recalls drug, openfda-device-recalls device.
- openfda-drug-shortages: https://api.fda.gov/drug/shortages.json?limit=50 ; same terms ; package_ndc, generic_name, status, initial_posting_date
- endoflife-nodejs, endoflife-python, endoflife-postgresql, endoflife-kubernetes: https://endoflife.date/api/<product>.json ; terms https://raw.githubusercontent.com/endoflife-date/endoflife.date/master/LICENSE ; cycle, release_date, latest, end_of_life (the date, or "true"/"false" where the source has a boolean)
- nobel-prizes: https://api.nobelprize.org/2.1/nobelPrizes?limit=50&sort=desc ; terms https://www.nobelprize.org/about/terms-of-use-for-api-nobelprize-org-and-data-nobelprize-org/ ; award_year, category, laureate, motivation
- met-museum-departments: https://collectionapi.metmuseum.org/public/collection/v1/departments ; terms https://metmuseum.github.io/ ; department_id*, department

Sources we expect the Gatekeeper to refuse or skip, kept so the gate is seen working. Do not write the expected result anywhere the model reads. If one is cleared after all, the crew collects it like any other. `refresh: daily`:
- openai-pricing-page (existing)
- hacker-news-front-page: https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=50 ; terms https://www.ycombinator.com/legal/ ; title, url, points*
- openrouter-models: https://openrouter.ai/api/v1/models ; terms https://openrouter.ai/terms ; provider, model, input_usd_per_1m, output_usd_per_1m
- reddit-machine-learning: https://www.reddit.com/r/MachineLearning.json ; terms https://redditinc.com/policies/user-agreement ; title, permalink
- nws-severe-alerts: https://api.weather.gov/alerts/active?severity=Severe ; terms https://www.weather.gov/disclaimer ; event, area, sent_at
- cisa-known-exploited: https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json ; terms https://www.cisa.gov/known-exploited-vulnerabilities-catalog ; cve_id, vendor, product, date_added
- bank-of-canada-fx: https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?recent=5 ; terms https://www.bankofcanada.ca/terms/ ; rate_date, series, rate*
- uk-carbon-intensity: https://api.carbonintensity.org.uk/regional ; terms https://api.carbonintensity.org.uk/ ; region, period_start, forecast_gco2_per_kwh*

Update the README's target table and its description of the shift, and docs/PLAN.md.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
