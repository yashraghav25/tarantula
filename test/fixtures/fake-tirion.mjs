/**
 * A stand-in for `tirion --format result-json`. Usage: node fake-tirion.mjs <control file> <tirion args...>
 * The control file holds { responses: [{ exit, result }] }; call n gets response n (the last one repeats).
 * Each call is recorded in <control file>.calls.jsonl with its arguments, environment and prompt.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const [control, ...args] = process.argv.slice(2);
const { responses } = JSON.parse(readFileSync(control, "utf8"));
const countFile = `${control}.count`;
const count = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) : 0;
writeFileSync(countFile, String(count + 1));

const promptArg = args[args.indexOf("--prompt") + 1] ?? "";
const prompt = promptArg.startsWith("@") ? readFileSync(promptArg.slice(1), "utf8") : promptArg;
appendFileSync(
  `${control}.calls.jsonl`,
  `${JSON.stringify({
    args,
    prompt,
    env: {
      TIRION_SETTINGS_PATH: process.env.TIRION_SETTINGS_PATH ?? null,
      TIRION_HOME: process.env.TIRION_HOME ?? null,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY ?? null,
      LOCALAPPDATA: process.env.LOCALAPPDATA ?? null,
      PARENT_ONLY_SECRET: process.env.PARENT_ONLY_SECRET ?? null,
    },
  })}\n`,
);

const response = responses[Math.min(count, responses.length - 1)];
process.stdout.write(`${JSON.stringify(response.result)}\n`);
process.exitCode = response.exit;
