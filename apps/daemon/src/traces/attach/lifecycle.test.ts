import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { Effect, Layer } from "effect";
import { DomainEvent } from "@polaris/protocol";
import { EventStore } from "../../store/EventStore.ts";
import { until } from "../../simulator/hub.testing.ts";
import { withProfiles } from "../profiles/testing.ts";
import { TEST_SESSION } from "../testing.ts";
import { InspectorTargets } from "./registry.ts";

// Use the production Layer's event subscription, not a test's direct prune call.
// TargetRegistry refuses cooperative attach on Windows: peer credentials are unavailable.
test.skipIf(process.platform === "win32").each([false, true])(
  "P9-3: archive retires launch capabilities even when immediately unarchived: %p",
  (unarchive) =>
    withProfiles(async ({ root, runtime }) => {
      const store = await runtime.runPromise(EventStore);

      const layer = InspectorTargets.layerAt(join(root, "lifecycle-bootstrap")).pipe(
        Layer.provide(Layer.succeed(EventStore, store))
      );

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const targets = yield* InspectorTargets;
            const script = join(root, "lifecycle.cjs");
            yield* Effect.promise(() => writeFile(script, "setInterval(() => {}, 1000);"));
            const environment = yield* Effect.promise(() => targets.environment(TEST_SESSION));

            const child = Bun.spawn([Bun.which("node")!, script], {
              env: { ...process.env, ...environment },
              stdout: "ignore",
              stderr: "ignore",
            });

            yield* Effect.addFinalizer(() =>
              Effect.promise(async () => {
                child.kill();
                await child.exited;
              })
            );

            const registered = () => {
              try {
                return targets.get(TEST_SESSION, child.pid);
              } catch {
                return null;
              }
            };

            yield* Effect.promise(() => until(() => registered() !== null));
            expect(registered()?.pid).toBe(child.pid);
            yield* store.commit({
              commandId: null,
              decide: () =>
                Effect.succeed([
                  DomainEvent.cases.SessionStateChanged.make({
                    sessionId: TEST_SESSION,
                    state: "archived",
                    reason: null,
                  }),
                  ...(unarchive
                    ? [
                        DomainEvent.cases.SessionStateChanged.make({
                          sessionId: TEST_SESSION,
                          state: "dormant",
                          reason: null,
                        }),
                      ]
                    : []),
                ]),
            });

            yield* Effect.promise(() => until(() => registered() === null));
            expect(registered()).toBeNull();

            // Presents the retired capability as the bootstrap does, and exits once it is refused.
            const peer = join(root, "peer.cjs");
            yield* Effect.promise(() =>
              writeFile(
                peer,
                `const socket = require('node:net').connect(process.env.POLARIS_PROFILE_SOCKET);
const token = process.env.POLARIS_PROFILE_TOKEN;
socket.on('error', () => {});
socket.on('close', () => process.exit(0));
socket.on('connect', () => socket.write(JSON.stringify({kind:'register',runtime:'node',pid:process.pid,token})+'\\n'));`
              )
            );

            const sibling = Bun.spawn([Bun.which("node")!, peer], {
              env: { ...process.env, ...environment, NODE_OPTIONS: "" },
              stdout: "ignore",
              stderr: "ignore",
            });

            yield* Effect.addFinalizer(() =>
              Effect.promise(async () => {
                sibling.kill();
                await sibling.exited;
              })
            );
            expect(yield* Effect.promise(() => sibling.exited)).toBe(0);
          })
        ).pipe(Effect.provide(layer))
      );
    }),
  60_000
);
