import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { Effect, Exit, Scope } from "effect";
import { mcpHttp, type McpListenPort } from "./http.ts";
import { McpTokens } from "./tokens.ts";
import { fakeCommands, workerBinding } from "./testing.ts";
import type { ConstellationCommands } from "./tools.ts";

const withClient = async (url: string, body: (client: Client) => Promise<void>) => {
  const client = new Client({ name: "d8-test", version: "1" });

  try {
    // SAFETY: SDK transport matches at runtime; sessionId differs only under exactOptionalPropertyTypes.
    await client.connect(new StreamableHTTPClientTransport(new URL(url)) as Transport);
    await body(client);
  } finally {
    await client.close();
  }
};

const progress = (client: Client) =>
  client.callTool({ name: "progress", arguments: { note: "Checks passed" } });

const failure = (call: Promise<unknown>) => call.then(() => "succeeded", String);

/** A worker's token and a way to open the Host's listener on it, all on one token store. */
const withHost = async (
  body: (
    token: string,
    listen: (commands: ConstellationCommands, port: McpListenPort) => Promise<Listener>
  ) => Promise<void>
) => {
  const root = newTempDir("polaris-mcp-reconnect-", { short: true });
  const layer = McpTokens.layer(join(root, "tokens.sqlite"));

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;
        const token = yield* tokens.issue(workerBinding);
        const context = yield* Effect.context<McpTokens>();

        const listen = (commands: ConstellationCommands, port: McpListenPort) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const scope = yield* Scope.make();
              const { origin } = yield* Scope.provide(scope)(mcpHttp(commands, port));

              return {
                origin,
                stop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
              };
            }).pipe(Effect.provideContext(context))
          );

        yield* Effect.promise(() => body(token, listen));
      }).pipe(Effect.provide(layer))
    );
  } finally {
    removeTempDir(root);
  }
};

interface Listener {
  readonly origin: string;
  readonly stop: () => Promise<void>;
}

test("a dropped transport reconnects on the same URL and the next tool call succeeds", () =>
  withHost(async (token, listen) => {
    const { commands } = fakeCommands();
    const first = await listen(commands, "stable");
    const url = `${first.origin}/mcp/${token}`;

    try {
      await withClient(url, async (client) => {
        expect((await progress(client)).isError).not.toBe(true);
        await first.stop();
        expect(await failure(progress(client))).not.toBe("succeeded");

        const second = await listen(commands, "stable");

        try {
          expect(second.origin).toBe(first.origin);
          expect((await progress(client)).isError).not.toBe(true);
        } finally {
          await second.stop();
        }
      });
    } finally {
      await first.stop();
    }
  }));

test("a call that fails inside the Daemon is a JSON-RPC error, and the next call succeeds", () =>
  withHost(async (token, listen) => {
    const fake = fakeCommands();
    let failures = 1;

    const commands: ConstellationCommands = {
      ...fake.commands,
      command: (binding, id, command) =>
        failures-- > 0
          ? Effect.die(new Error("store busy"))
          : fake.commands.command(binding, id, command),
    };

    const listener = await listen(commands, 0);

    try {
      await withClient(`${listener.origin}/mcp/${token}`, async (client) => {
        const error = await progress(client).then(
          () => null,
          (cause: unknown) => cause
        );

        if (!(error instanceof McpError))
          throw new Error("Expected an MCP error", { cause: error });
        expect(error.code).toBe(ErrorCode.InternalError);
        expect(error.message).toContain("Polaris couldn't finish this request");
        expect((await progress(client)).isError).not.toBe(true);
        expect(fake.calls).toHaveLength(1);
      });
    } finally {
      await listener.stop();
    }
  }));
