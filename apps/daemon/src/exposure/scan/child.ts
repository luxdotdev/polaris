/**
 * `polaris exposure-extract`: each Service's extraction in its own process, so a runaway or an
 * out-of-memory in repository code ends the child, never the Daemon. Reads one `ExtractJob` per
 * line on stdin and writes one `Extracted` per line on stdout, or `{}` when a job fails.
 */
import { Schema } from "effect";
import { loadAstGrep, type AstGrep } from "../../rules/patterns/native.ts";
import { extract, ExtractJob } from "./extract.ts";

const decodeJob = Schema.decodeUnknownSync(Schema.fromJsonString(ExtractJob));

const reply = async (napi: AstGrep, line: string) => {
  try {
    return JSON.stringify(await extract(napi, decodeJob(line)));
  } catch {
    return "{}";
  }
};

/** The `exposure-extract` command: answers until stdin closes, then exits 0. */
export const runExtractChild = async (): Promise<number> => {
  const napi = await loadAstGrep();

  for await (const line of console) {
    if (line.trim() === "") continue;
    await Bun.write(Bun.stdout, `${await reply(napi, line)}\n`);
  }

  return 0;
};
