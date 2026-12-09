import {
  boundedLessons,
  briefMaxChars,
  corrected,
  idleCases,
  lessons,
  promptFor,
  recallCases,
  replyCases,
  startupCases,
  workspaceInstructions,
} from "./fixtures.ts";
import { score } from "./score.ts";

const usage =
  "usage: bun tooling/memory-pilot/pilot.ts fixtures | workspace | prompt <id> | score <capture.json>";

export async function main(args: readonly string[]): Promise<number> {
  const [command, value] = args;

  if (args.length === 1 && command === "fixtures") {
    console.log(
      JSON.stringify(
        {
          lessons,
          corrected,
          replyCases,
          recallCases,
          startupCases,
          idleCases,
          briefMaxChars,
          boundedLessons,
        },
        null,
        2
      )
    );

    return 0;
  }

  if (args.length === 1 && command === "workspace") {
    process.stdout.write(workspaceInstructions);

    return 0;
  }

  if (args.length === 2 && command === "prompt" && value !== undefined) {
    const prompt = promptFor(value);

    if (prompt === undefined) throw new Error(`Unknown prompt: ${value}`);
    console.log(prompt);

    return 0;
  }

  if (args.length === 2 && command === "score" && value !== undefined) {
    const scored = score(await Bun.file(value).text());
    console.log(JSON.stringify(scored, null, 2));

    return scored.total.passed === scored.total.total ? 0 : 1;
  }

  throw new Error(usage);
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(String(error));
    process.exitCode = 2;
  }
}
