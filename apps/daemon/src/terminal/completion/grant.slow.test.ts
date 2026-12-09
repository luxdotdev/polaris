import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectRpcWith, socketTransport } from "@polaris/client";
import { ExtensionDaemonRpcs, NotGranted } from "@polaris/protocol";
import { Effect, Layer, Redacted } from "effect";
import { scopedTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { startServer } from "../../transport/server.ts";
import { TEST_USER_KEY } from "../../transport/userAccess.testing.ts";
import { TerminalRpcsLive } from "../TerminalRpcs.ts";
import { TerminalsLive } from "../Terminals.ts";

const identity = {
  clientName: "test",
  clientVersion: "0",
  deviceLabel: "Completion test",
  capabilities: [],
};

test("an Extension refused Terminal input is also refused completion on the same Terminal", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scopedTempDir("pl-comp-", { short: true });

        const server = yield* startServer({
          root,
          socketPath: join(root, "d.sock"),
          lockPath: join(root, "d.lock"),
          handlers: TerminalRpcsLive.pipe(
            Layer.provide(Layer.merge(TerminalsLive, EventStore.layerSqlite(":memory:")))
          ),
          capabilities: ["terminal", "terminal.completion"],
        });

        const connect = () =>
          socketTransport(server.socketPath).pipe(
            Effect.flatMap((transport) => connectRpcWith(ExtensionDaemonRpcs, transport))
          );

        const desktop = yield* connect();
        yield* desktop.client.hello({ ...identity, ...TEST_USER_KEY });

        const { terminalId } = yield* desktop.client["terminal.open"]({
          cwd: root,
          cols: 80,
          rows: 24,
          argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
        });

        const payload = {
          terminalId,
          cwd: root,
          script: [process.execPath, "-e", "console.log('completed')"],
        };

        const pairing = yield* desktop.client["extensions.pair"]({
          name: "Read-only Extension",
          grant: ["read"],
        });

        const extension = yield* connect();
        yield* extension.client.hello({
          ...identity,
          extensionToken: Redacted.make(pairing.token),
        });

        expect(
          yield* Effect.flip(
            extension.client["terminal.input"]({ terminalId, data: new Uint8Array() })
          )
        ).toEqual(new NotGranted({ what: "terminal.input", needed: null }));
        expect(
          yield* Effect.flip(extension.client["terminal.completionGenerate"](payload))
        ).toEqual(new NotGranted({ what: "terminal.completionGenerate", needed: null }));
        expect(yield* desktop.client["terminal.completionGenerate"](payload)).toMatchObject({
          stdout: "completed\n",
          exitCode: 0,
        });
      })
    )
  );
}, 10_000);
