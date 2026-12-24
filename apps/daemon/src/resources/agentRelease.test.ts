import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, ResourceRpcs, SessionId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { Headers } from "effect/http";
import { Rpc } from "effect/rpc";
import { RequestId } from "effect/rpc/RpcMessage";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { type Actor, ConnectionActor } from "../transport/actor.ts";
import { processIdentity } from "./process.ts";
import { ResourceRpcsLive } from "./rpc.ts";
import { HostResources } from "./service.ts";

const CHOSEN = "words an agent picked";

/** The command ids committed when `actor` releases a lease as `CHOSEN`. */
const releasedAs = (actor: Actor) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const root = yield* scopedTempDir("polaris-release-", { short: true });

      const services = yield* Layer.build(
        ResourceRpcsLive.pipe(
          Layer.provideMerge(HostResources.layer),
          Layer.provideMerge(EventStore.layerSqlite(join(root, "store.sqlite")))
        )
      );

      return yield* Effect.gen(function* () {
        const store = yield* EventStore;
        const identity = yield* Effect.promise(() => processIdentity(process.pid));

        const call = {
          client: new Rpc.ServerClient(1).annotate(ConnectionActor, actor),
          requestId: RequestId("1"),
          headers: Headers.empty,
        };

        const settled = <A, E>(answer: A | Effect.Effect<A, E>) =>
          Effect.isEffect(answer) ? answer : Effect.succeed(answer);

        const acquire = yield* ResourceRpcs.accessHandler("host.resources.acquire");
        const release = yield* ResourceRpcs.accessHandler("host.resources.release");

        yield* settled(
          acquire(
            {
              requestId: "lease",
              name: "bench",
              processId: process.pid,
              processIdentity: identity!,
              command: ["true"],
              sessionId: null,
            },
            call
          )
        );
        const before = (yield* store.model).sequence;
        yield* settled(release({ commandId: CommandId.make(CHOSEN), leaseId: "lease" }, call));

        const events = yield* store.readEvents({
          after: before,
          upTo: (yield* store.model).sequence,
          sessionId: null,
        });

        return events.map((e) => e.commandId).filter((id) => id !== null);
      }).pipe(Effect.provide(services));
    }).pipe(Effect.scoped)
  );

test("a lease an agent releases commits under a digest, never the id it picked (ENG-1779)", async () => {
  const session = await releasedAs({ kind: "agentSession", sessionId: SessionId.make("s") });
  const unknown = await releasedAs({ kind: "agentUnattributed", harnessServer: "codex" });

  for (const ids of [session, unknown]) {
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/^agent:[0-9a-f]{64}$/);
  }

  expect(unknown).not.toEqual(session);
});

test("the user's own release keeps its command id", async () => {
  expect(await releasedAs({ kind: "user" })).toEqual([CommandId.make(CHOSEN)]);
});
