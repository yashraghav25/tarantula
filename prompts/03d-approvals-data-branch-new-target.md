Three changes before the first real shift. Make one commit for each.

1. A human approval must settle unclear terms. Today `decide` in src/gatekeeper/decide.ts returns `needs_approval` for an `unclear` verdict before it looks at the approval, so a target approved from the inbox can never be cleared. Azure is stuck this way: approvals/azure-retail-prices.json names tonight's terms hash and the shift still skips it.
   - An `unclear` verdict with an approval record for tonight's exact terms hash is `cleared`. The reason must say that the model found the terms unclear and who approved them.
   - Without a matching approval it stays `needs_approval`, as now.
   - Everything else keeps its order and result: robots.txt, changed or unavailable terms, no verdict at all, and `forbidden` still stop the target whatever the approval says.
   - Update the rules comment, README and docs/PLAN.md. Test unclear with a matching approval, with an approval for another hash, and with none; and forbidden with a matching approval, which stays blocked.

2. Each shift needs its own data branch. `publishData` in src/shift/data.ts names the branch `crew/data-<night>`, so a second shift on the same date finds the first shift's merged PR, treats it as its own and reports `merged` although its rows never landed.
   - Name the branch after the shift: `crew/data-<plan.id>`.
   - When the shift's rows are identical to what main already has, the outcome is `skipped` with a reason that says so, not `failed`.
   - Test two shifts on one date with the fake GitHub: both sets of rows reach main. Test the identical-rows case too.

3. Add a target to targets.yaml: `aws-bedrock-foundation-models`, another official AWS price list, with the models (OpenAI, Cohere and others) that the AmazonBedrock list leaves out.
   - url: https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/region_index.json
   - The same `kind`, `terms_url`, `fields`, `min_delay_seconds` and `follow` settings as `aws-bedrock-price-list`.
   - Do not write its extractor or a fixture, and do not create an approval. The night crew's Builder writes the extractor during the shift, after a person approves the target.
   - Mention it in the README's list of targets if there is one.

Run `npm test` and `npm run typecheck` before you finish, and keep the SonarQube checks passing.
