import { connectRpcWith, socketTransport } from "@polaris/client";
import { Command, CommandId, ExtensionDaemonRpcs } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { TrustRecord, trustDirectory } from "../languages/trust/index.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";

/** The Daemon process from source, as a Host runs it: its Engine and Trust records share one home. */
const daemon = (home: string) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn(["bun", join(import.meta.dir, "../main.testing.ts"), "serve"], {
        env: { ...process.env, POLARIS_HOME: home, HOME: home, POLARIS_DEVELOPER_MODE: "off" },
        stdout: "ignore",
        stderr: "ignore",
      })
    ),
    (child) =>
      Effect.promise(() => {
        child.kill();

        return child.exited;
      })
  );

const awaitSocket = (path: string) =>
  Effect.gen(function* () {
    for (let i = 0; i < 800 && !existsSync(path); i++) yield* Effect.sleep("25 millis");
  });

test.skipIf(process.platform === "win32")(
  "the real Daemon trusts a Workspace the user's Client cloned, and not one it only registered",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const home = yield* scopedTempDir("a2-", { short: true });
          const work = yield* scopedTempDir("a2w-", { short: true });
          yield* daemon(home);
          const socket = join(home, "daemon.sock");
          yield* awaitSocket(socket);

          const { client } = yield* connectRpcWith(
            ExtensionDaemonRpcs,
            yield* socketTransport(socket)
          );

          yield* client.hello({
            clientName: "start-trust",
            clientVersion: "0",
            deviceLabel: "Desktop",
            capabilities: [],
            ...TEST_USER_KEY,
          });

          for (const origin of ["cloned", "existing"] as const) {
            const path = join(work, origin);
            mkdirSync(join(path, ".git"), { recursive: true });
            yield* client.dispatch({
              commandId: CommandId.make(`register-${origin}`),
              command: Command.cases.RegisterWorkspace.make({ path, name: origin, origin }),
            });
          }

          const directory = trustDirectory(home);

          const records = readdirSync(directory).map((file) =>
            Schema.decodeUnknownSync(TrustRecord)(
              JSON.parse(readFileSync(join(directory, file), "utf8"))
            )
          );

          expect(records.map((r) => [r.canonicalRoot, r.trust.trusted])).toEqual([
            [realpathSync(join(work, "cloned")), true],
          ]);
        })
      )
    ),
  60_000
);
