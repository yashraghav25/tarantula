/** The prompt the Builder gives Tirion to write or repair one extractor. */
import type { FetchedPage } from "../extractors/contract.ts";
import type { Breakage } from "../keeper/keeper.ts";
import { numberFieldsOf, type Target } from "../targets.ts";

export interface BuildPromptInput {
  target: Target;
  kind: "new" | "repair";
  /** Paths of the saved fixture pages, relative to the worktree, in fetch order. */
  fixtureFiles: readonly string[];
  pages: readonly FetchedPage[];
  evidence: Breakage | null;
}

const preview = (body: string): string => (body.length > 4000 ? `${body.slice(0, 4000)}\n... (${body.length} characters in all; read the file)` : body);

/** The test command Tirion runs; `--configLoader native` keeps vitest from writing to node_modules/.vite-temp. */
export const testCommand = (testFile: string): string => `npx vitest run --configLoader native ${testFile}`;

/** Names the target's number fields (its `number_fields`), or nothing when it has none. */
function numberFieldsLine(numbers: readonly string[]): string {
  if (numbers.length === 0) return "";
  const names = numbers.map((field) => `\`${field}\``).join(", ");
  return `${names} ${numbers.length === 1 ? "is a finite number" : "are finite numbers"} (JSON numbers, not strings); `;
}

export function buildPrompt({ target, kind, fixtureFiles, pages, evidence }: BuildPromptInput): string {
  const extractor = `src/extractors/${target.id}.ts`;
  const test = `test/extractors/${target.id}.test.ts`;
  const numbers = numberFieldsOf(target);
  const lines = [
    kind === "new" ? `Write the extractor for the target \`${target.id}\`.` : `Repair the extractor for the target \`${target.id}\`. It broke tonight.`,
    "",
    "Change only these two files:",
    `- \`${extractor}\``,
    `- \`${test}\``,
    "You may also add or extend a file in `src/extractors/shared/` (with its test in `test/extractors/shared/`) when a similar extractor exists, as long as every existing test still passes.",
    "Do not change any other file, add a dependency, or fetch anything from the network.",
    "",
    "## Reuse before you write",
    "- Look in `src/extractors/shared/` and at the existing extractors in `src/extractors/` first.",
    "- Use a shared helper instead of copying code. When a similar extractor exists, move what both need into `src/extractors/shared/` rather than copying it: the quality gate fails a PR with more than 3% duplicated new lines.",
    "- Your test must not copy blocks from other tests either; use the helpers in test/extractors/helpers.ts.",
    `- Nothing in \`src/extractors/shared/\` is a target's extractor: the target's extractor is only \`${extractor}\`.`,
    "Work inside the shell sandbox. Never ask to run a command outside it.",
    "",
    "## The contract (src/extractors/contract.ts; read it, do not change it)",
    "- Export `function extract(input: ExtractInput): unknown[]`. `input.pages` holds every body the Keeper fetched, in order; `input.seenDate` is YYYY-MM-DD.",
    `- Return one object per row with exactly these fields: ${[...new Set([...target.fields, "source_url", "seen_date"])].join(", ")}.`,
    `- \`source_url\` is the URL of the page the row came from; \`seen_date\` is \`input.seenDate\`. Fields ending in \`_usd_per_1m\` are numbers in US dollars per 1M tokens; ${numberFieldsLine(numbers)}the others are non-empty strings.`,
    "- Validate what you read from the page with zod. Never fetch: the Keeper does that.",
    "- A record with no value for one of the fields is left out. Never invent a value: no defaults, no placeholders, no guesses.",
    "- See src/extractors/azure-retail-prices.ts and test/extractors/azure-retail-prices.test.ts for the style.",
    "",
    "## The target",
    `- URL: ${target.url}`,
    `- Kind: ${target.kind}`,
    "",
    "## Saved fixture (fetched by the Keeper tonight)",
    ...fixtureFiles.map((file, i) => `- \`${file}\` from ${pages[i]?.url ?? "?"}`),
    `- The test reads them with \`fixturePages\` and \`validRows\` from test/extractors/helpers.ts; their URLs are in the folder's urls.json.`,
    "",
    "First page, start:",
    "```",
    preview(pages[0]?.body ?? ""),
    "```",
  ];
  if (evidence !== null) {
    lines.push("", "## What failed", `- ${evidence.kind}: ${evidence.message}`, ...evidence.details.slice(0, 10).map((d) => `  - ${d}`));
  }
  lines.push("", "## Done means", `\`${testCommand(test)}\` passes, and the test checks real rows from the fixture. Run it exactly like that: it writes nothing outside the sandbox.`, "Run only that command: never `npm test` or the whole suite. The crew and GitHub run the rest.", "");
  return lines.join("\n");
}
