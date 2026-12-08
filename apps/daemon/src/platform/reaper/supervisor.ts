import { isAbsolute } from "node:path";
import { DARWIN_BOOTSTRAP, DARWIN_OWNER_READY } from "./launchArgs.ts";

const START_TIMEOUT_MS = 5_000;

/** Inherit the command’s stdio unchanged. The parent never sends protocol frames over IPC. */
export const runProcessSupervisor = async (
  argv: ReadonlyArray<string>,
  startTimeout = START_TIMEOUT_MS
): Promise<number> => {
  const stage = process.platform === "darwin" ? argv[0] : undefined;
  const darwin = stage === DARWIN_BOOTSTRAP || stage === DARWIN_OWNER_READY;
  const [cwd, program, ...args] = darwin ? argv.slice(1) : argv;

  if (process.send === undefined || !cwd || !program || !isAbsolute(program)) return 1;

  try {
    if (stage === DARWIN_BOOTSTRAP) {
      const { becomeDarwinOwner } = await import("./darwinSpawn.ts");

      return becomeDarwinOwner(argv.slice(1));
    }

    const { runGatedProcess } = await import("./gated.ts");

    return await runGatedProcess({ cwd, program, args }, darwin, startTimeout);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));

    return 1;
  }
};
