import { expect } from "bun:test";
import { join, resolve } from "node:path";
import { SessionId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { harnessProcesses } from "../harness/processIdentity.ts";
import { posixTest } from "../platform/testing.ts";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { startServer } from "../transport/server.ts";
import { HostResources } from "./index.ts";
import { ResourceRpcsLive } from "./rpc.ts";

const main = resolve(import.meta.dir, "../main.ts");

const temporary = scopedTempDir("pl-lease-", { short: true });

/** `polaris lease` started below a process the Daemon attributes to an Agent Session. */
const leaseInSession = (root: string, socketPath: string, args: ReadonlyArray<string>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = Bun.spawn(
        ["/bin/sh", "-c", 'read -r go && exec "$@"', "gate", process.execPath, main, ...args],
        {
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            POLARIS_HOME: root,
            POLARIS_HOST_SOCKET: socketPath,
            POLARIS_SESSION_ID: undefined,
            POLARIS_LEASE_HELD: undefined,
          },
        }
      );

      const unregister = harnessProcesses.register(child.pid, {
        kind: "agentSession",
        sessionId: SessionId.make("lease-agent"),
      });

      return { child, unregister };
    }),
    ({ child, unregister }) =>
      Effect.sync(() => {
        unregister();

        if (child.exitCode === null) child.kill("SIGKILL");
      })
  ).pipe(
    Effect.flatMap(({ child }) =>
      Effect.promise(async () => {
        await child.stdin.write("go\n");
        await child.stdin.end();

        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);

        return { code, stdout, stderr };
      })
    )
  );

posixTest("Windows bug: polaris lease gates its command through /bin/sh and fd 3 (ENG-318)")(
  "polaris lease inside an Agent Session runs its command, and a refusal shows the Daemon's message (ENG-1079)",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* temporary;

          const handlers = ResourceRpcsLive.pipe(
            Layer.provide(HostResources.layer),
            Layer.provide(EventStore.layerSqlite(join(root, "state.sqlite"))),
            Layer.orDie
          );

          const server = yield* startServer({
            root,
            socketPath: join(root, "d.sock"),
            lockPath: join(root, "d.lock"),
            // SAFETY: the layer provides only the resource RPC handlers, which the server takes.
            handlers: handlers,
          });

          const ran = yield* leaseInSession(root, server.socketPath, [
            "lease",
            "smoke",
            "--",
            "echo",
            "ok",
          ]);

          const refused = yield* leaseInSession(root, server.socketPath, [
            "lease",
            "nope",
            "--",
            "echo",
            "ok",
          ]);

          expect({ ran, refused }).toEqual({
            ran: { code: 0, stdout: "ok\n", stderr: "waiting on smoke\n" },
            refused: {
              code: 1,
              stdout: "",
              stderr:
                "waiting on nope\npolaris lease: Unknown resource nope; declare it on this Host first\n",
            },
          });
        })
      )
    ),
  30_000
);
