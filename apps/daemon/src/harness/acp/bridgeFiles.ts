/**
 * The stdio MCP entries an ACP session gets for the Daemon's loopback servers: each URL (its
 * path is the session's token) goes into a private file, and the entry runs
 * `polaris mcp-bridge <file>`, so the agent's argv and env name only the file.
 */
import type { SessionId } from "@polaris/protocol";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, type Scope } from "effect";
import { isEmbeddedPath } from "../../platform/index.ts";
import { type ConfigFiles, realConfigFiles } from "../browser/sessionConfig.ts";
import type * as P from "./protocol.ts";

/** How this Daemon runs itself: the compiled binary, or Bun on `main.ts` from source. */
export const bridgeCommand = (): ReadonlyArray<string> =>
  isEmbeddedPath(import.meta.path)
    ? [process.execPath]
    : [process.execPath, fileURLToPath(new URL("../../main.ts", import.meta.url))];

export interface BridgeFiles {
  /**
   * The stdio entry named `name` that relays to `url`, while the scope lasts: closing it removes
   * the file. Each open writes its own file, so a Harness replacement can't lose a fresh one.
   */
  readonly hold: (
    sessionId: SessionId,
    name: string,
    url: string
  ) => Effect.Effect<P.McpServerStdio, unknown, Scope.Scope>;
}

/**
 * Files live in `dir`, one directory per driver. Sessions open only once the Daemon lock is
 * held, so no other process owns them: the first write removes what an earlier Daemon left.
 */
export const bridgeFiles = (
  dir: string,
  files: ConfigFiles = realConfigFiles,
  command: ReadonlyArray<string> = bridgeCommand()
): BridgeFiles => {
  let swept: Promise<void> | null = null;

  const sweep = async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await Promise.all((await files.list(dir)).map((name) => files.remove(join(dir, name))));
  };

  const write = async (sessionId: SessionId, name: string, url: string) => {
    await (swept ??= sweep());
    const nonce = randomBytes(8).toString("hex");
    const path = join(dir, `${encodeURIComponent(sessionId)}.${name}.${nonce}.json`);
    await files.write(path, `${JSON.stringify({ url })}\n`);

    return path;
  };

  return {
    hold: (sessionId, name, url) =>
      Effect.acquireRelease(
        Effect.tryPromise(() => write(sessionId, name, url)),
        (path) => Effect.promise(() => files.remove(path).catch(() => {}))
      ).pipe(
        Effect.map((path) => {
          const [executable = process.execPath, ...first] = command;

          return { name, command: executable, args: [...first, "mcp-bridge", path], env: [] };
        })
      ),
  };
};
