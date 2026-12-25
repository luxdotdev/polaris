import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, ResourceRpcs, SessionId } from "@polaris/protocol";
import { Deferred, Effect, Layer } from "effect";
import { Headers } from "effect/http";
import { Rpc } from "effect/rpc";
import { RequestId } from "effect/rpc/RpcMessage";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { type Actor, ConnectionActor, userActor } from "../transport/actor.ts";
import { processIdentity } from "./process.ts";
import { ResourceRpcsLive } from "./rpc.ts";
import { HostResources } from "./service.ts";

const OTHER = SessionId.make("s-other");

const WORDS = "path traversal in read.ts";

/** Everything the other session chose or that names it. */
const SECRETS = [OTHER, WORDS, "other-lease", "other-waiter"];

let connections = 0;

const connect = (actor: Actor) => ({
  client: new Rpc.ServerClient(++connections).annotate(ConnectionActor, actor),
  requestId: RequestId("1"),
  headers: Headers.empty,
});

/** What a handler answers, whichever way it does. */
const settled = <A, E, R>(
  answer: A | Deferred.Deferred<A, E> | Effect.Effect<A | Deferred.Deferred<A, E>, E, R>
): Effect.Effect<A, E, R> =>
  Effect.flatMap(
    Effect.isEffect(answer) ? answer : Effect.succeed(answer),
    (value): Effect.Effect<A, E> =>
      Deferred.isDeferred<A, E>(value) ? Deferred.await(value) : Effect.succeed(value)
  );

/** The handlers as connections call them, over a real store. */
const rpcs = Effect.gen(function* () {
  const root = yield* scopedTempDir("polaris-answers-", { short: true });

  const services = yield* Layer.build(
    ResourceRpcsLive.pipe(
      Layer.provideMerge(HostResources.layer),
      Layer.provideMerge(EventStore.layerSqlite(join(root, "store.sqlite")))
    )
  );

  const identity = (yield* Effect.promise(() => processIdentity(process.pid)))!;
  const on = Effect.provide(services);
  const acquire = yield* on(ResourceRpcs.accessHandler("host.resources.acquire"));
  const release = yield* on(ResourceRpcs.accessHandler("host.resources.release"));
  const get = yield* on(ResourceRpcs.accessHandler("host.resources.get"));
  const declare = yield* on(ResourceRpcs.accessHandler("host.resources.declare"));
  const remove = yield* on(ResourceRpcs.accessHandler("host.resources.remove"));
  const setCap = yield* on(ResourceRpcs.accessHandler("host.workers.setCap"));
  const id = () => CommandId.make(crypto.randomUUID());

  type Call = ReturnType<typeof connect>;

  return {
    acquire: (
      call: Call,
      requestId: string,
      name: string,
      sessionId: SessionId,
      command: ReadonlyArray<string>
    ) =>
      settled(
        acquire(
          {
            requestId,
            name,
            processId: process.pid,
            processIdentity: identity,
            command,
            sessionId,
          },
          call
        )
      ).pipe(on),
    release: (call: Call, leaseId: string) =>
      settled(release({ commandId: id(), leaseId }, call)).pipe(on),
    get: (call: Call) => settled(get({}, call)).pipe(on),
    declare: (call: Call, name: string) =>
      settled(declare({ commandId: id(), name }, call)).pipe(on),
    remove: (call: Call, name: string) => settled(remove({ commandId: id(), name }, call)).pipe(on),
    setCap: (call: Call) => settled(setCap({ commandId: id(), cap: null }, call)).pipe(on),
  };
});

const agents: Array<Actor> = [
  { kind: "agentSession", sessionId: SessionId.make("s-reader") },
  { kind: "agentUnattributed", harnessServer: "codex" },
];

test.each(agents)(
  "no host.resources answer gives an agent another session's lease ($kind, V-548)",
  async (actor) => {
    const { answers, replayed, whole } = await Effect.runPromise(
      Effect.gen(function* () {
        const host = yield* rpcs;
        const other = connect({ kind: "agentSession", sessionId: OTHER });
        const reader = connect(actor);
        const mine = SessionId.make("s-reader");

        yield* host.acquire(other, "other-lease", "bench", OTHER, ["sh", "-c", WORDS]);
        yield* host
          .acquire(other, "other-waiter", "bench", OTHER, [WORDS])
          .pipe(Effect.ignore, Effect.forkScoped);

        while ((yield* host.get(connect(userActor))).waiting.length === 0) yield* Effect.sleep(5);
        yield* host.acquire(reader, "mine", "heavy", mine, ["true"]);
        yield* host.acquire(reader, "spent", "smoke", mine, ["true"]);

        return {
          answers: [
            yield* host.release(reader, "spent"),
            yield* host.get(reader),
            yield* host.declare(reader, "extra"),
            yield* host.remove(reader, "extra"),
            yield* host.setCap(reader),
          ],
          // The same process may ask again for a lease another connection asked for.
          replayed: yield* host.acquire(reader, "other-lease", "bench", mine, ["mine"]),
          whole: yield* host.get(connect(userActor)),
        };
      }).pipe(Effect.scoped)
    );

    for (const answer of answers) {
      const sent = JSON.stringify(answer);

      for (const secret of SECRETS) expect(sent).not.toContain(secret);
      // Its own lease in full, and which resources are held or waited for.
      expect(answer.resourceLeases.find((lease) => lease.id === "mine")).toMatchObject({
        sessionId: "s-reader",
        command: ["true"],
        processId: process.pid,
      });
      expect(answer.resourceLeases.map((lease) => lease.resource).toSorted()).toEqual([
        "bench",
        "heavy",
      ]);
      expect(answer.waiting.map((waiter) => waiter.resource)).toEqual(["bench"]);
    }

    expect(replayed).toMatchObject({ sessionId: "s-reader", command: ["mine"] });

    expect(whole.resourceLeases.find((lease) => lease.id === "other-lease")).toMatchObject({
      sessionId: OTHER,
      command: ["sh", "-c", WORDS],
      processId: process.pid,
    });
    expect(whole.waiting.map((waiter) => waiter.requestId)).toEqual(["other-waiter"]);
  }
);
