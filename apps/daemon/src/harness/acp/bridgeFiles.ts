/**
 * The stdio MCP entries an ACP session gets for the Daemon's loopback servers: each URL (its
 * path is the session's token) goes into a private file, and the entry runs
 * `polaris mcp-bridge <file>`, so the agent's argv and env name only the file. A gateway entry
 * (`polaris mcp-gateway <file>`) holds every backend in one such file.
 */
import type { SessionId } from "@polaris/protocol";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, type Scope } from "effect";
import { isEmbeddedPath } from "../../platform/index.ts";
import { type ConfigFiles, realConfigFiles } from "../browser/sessionConfig.ts";
import type { BackendSpec, GatewayFile } from "../../cli/mcpGateway/file.ts";
import { GATEWAY_NAME } from "../../cli/mcpGateway/file.ts";
import type * as P from "./protocol.ts";

/** How this Daemon runs itself: the compiled binary, or Bun on `main.ts` from source. */
export const bridgeCommand = (): ReadonlyArray<string> =>
  isEmbeddedPath(import.meta.path)
    ? [process.execPath]
    : [process.execPath, fileURLToPath(new URL("../../main.ts", import.meta.url))];

/** A bridge's URL, or a gateway's backends. */
type StdioLaunch = Omit<P.McpServerStdio, "name">;

type BridgeFile = { readonly url: string } | GatewayFile | StdioLaunch;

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
  /** Keep the stdio server's command, arguments and env out of the Harness's argv and env. */
  readonly holdStdio: (
    sessionId: SessionId,
    server: P.McpServerStdio
  ) => Effect.Effect<P.McpServerStdio, unknown, Scope.Scope>;
  /** The named entry that runs `polaris mcp-gateway` over `backends`, while the scope lasts. */
  readonly holdGateway: (
    sessionId: SessionId,
    backends: ReadonlyArray<BackendSpec>,
    name?: GatewayFile["name"]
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

  const write = async (sessionId: SessionId, name: string, content: BridgeFile) => {
    await (swept ??= sweep());
    const nonce = randomBytes(8).toString("hex");
    const path = join(dir, `${encodeURIComponent(sessionId)}.${name}.${nonce}.json`);
    await files.write(path, `${JSON.stringify(content)}\n`);

    return path;
  };

  const held = (sessionId: SessionId, name: string, mode: string, content: BridgeFile) =>
    Effect.acquireRelease(
      Effect.tryPromise(() => write(sessionId, name, content)),
      (path) => Effect.promise(() => files.remove(path).catch(() => {}))
    ).pipe(
      Effect.map((path) => {
        const [executable = process.execPath, ...first] = command;

        return { name, command: executable, args: [...first, mode, path], env: [] };
      })
    );

  return {
    hold: (sessionId, name, url) => held(sessionId, name, "mcp-bridge", { url }),
    holdStdio: (sessionId, { name, ...launch }) => held(sessionId, name, "mcp-stdio", launch),
    holdGateway: (sessionId, backends, name) =>
      held(
        sessionId,
        name ?? GATEWAY_NAME,
        "mcp-gateway",
        name === undefined ? { backends } : { name, backends }
      ),
  };
};
