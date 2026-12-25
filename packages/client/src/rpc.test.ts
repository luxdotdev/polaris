import { describe, expect, test } from "bun:test";
import { type ByteTransport, makeWire, NotShared, type TransportError } from "@polaris/protocol";
import {
  type Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Option,
  Fiber,
  Predicate,
  Queue,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { constPong, RequestId, ResponseExitDieEncoded } from "effect/rpc/RpcMessage";
import { connectRpc, connectTeammateRpc } from "./rpc.ts";

/** The parts of a message from the Client that the peer looks at. */
const Sent = Schema.Struct({
  _tag: Schema.String,
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
});

const decodeSent = Schema.decodeUnknownSync(Schema.fromJsonString(Sent));

type Pipe = Queue.Queue<Uint8Array, TransportError | Cause.Done>;

/**
 * A Client connection to a silent peer: the peer's Wire records every message
 * the Client sends and answers only when told to.
 */
const silentPeer = (
  options: { readonly keepAliveStreams?: boolean; readonly pingIntervalMs?: number } = {},
  connect: typeof connectRpc = connectRpc
) =>
  Effect.gen(function* () {
    const toPeer: Pipe = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();
    const toClient: Pipe = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();

    const side = (inbox: Pipe, outbox: Pipe): ByteTransport => ({
      incoming: Stream.fromQueue(inbox),
      write: (bytes) => Effect.sync(() => Queue.offerUnsafe(outbox, bytes)),
      close: Effect.sync(() => Queue.endUnsafe(outbox)),
    });

    const received: Array<typeof Sent.Type> = [];
    const inbox = yield* Queue.unbounded<typeof Sent.Type>();

    const peer = yield* makeWire(side(toPeer, toClient), (text) =>
      Effect.sync(() => {
        const message = decodeSent(text);
        received.push(message);
        Queue.offerUnsafe(inbox, message);
      })
    );

    const transport = { ...side(toClient, toPeer), diagnose: Effect.die("unused") };
    const connection = yield* connect(transport, { pingIntervalMs: 20, ...options });
    const pings = () => received.filter(Predicate.isTagged("Ping")).length;

    const takeTag = (tag: string): Effect.Effect<typeof Sent.Type> =>
      Effect.gen(function* () {
        while (true) {
          const next = yield* Queue.take(inbox);

          if (next._tag === tag) return next;
        }
      });

    return { connection, peer, received, pings, takeTag };
  });

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(TestClock.layer())));

/** Runs `use` with a `suspend` that skips time while timers stand still, as iOS does to an app. */
const withSuspension = <A, E, R>(use: (suspend: (ms: number) => void) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const ticked = clock.currentTimeMillisUnsafe.bind(clock);
    let skipped = 0;
    const now = () => ticked() + skipped;

    Object.assign(clock, { currentTimeMillisUnsafe: now, currentTimeMillis: Effect.sync(now) });

    return yield* use((ms) => {
      skipped += ms;
    });
  });

describe("keepalive", () => {
  test("a Client with only a subscription open sends no pings", async () => {
    const pings = await run(
      Effect.gen(function* () {
        const { connection, pings, takeTag } = yield* silentPeer();
        yield* Stream.runDrain(connection.client.subscribeHost({ afterSequence: null })).pipe(
          Effect.forkScoped
        );
        yield* takeTag("Request");
        yield* TestClock.adjust(Duration.millis(150));

        return pings();
      })
    );

    expect(pings).toBe(0);
  });

  test("with keepAliveStreams, a Client with only a subscription open loses a silent peer", async () => {
    const lost = await run(
      Effect.gen(function* () {
        const { connection, takeTag } = yield* silentPeer({ keepAliveStreams: true });
        yield* Stream.runDrain(connection.client.subscribeHost({ afterSequence: null })).pipe(
          Effect.forkScoped
        );
        const losing = yield* connection.lost.pipe(Effect.exit, Effect.forkScoped);
        yield* takeTag("Request");

        for (let i = 0; i < 4; i++) yield* TestClock.adjust(Duration.millis(20));

        return yield* Fiber.join(losing);
      })
    );

    expect(Exit.isFailure(lost)).toBe(true);
  });

  test("pings while a reply is due, stop once it came, and a silent peer is lost", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { connection, peer, pings, takeTag } = yield* silentPeer();

        const hello = yield* connection.client
          .hello({ clientName: "t", clientVersion: "0", deviceLabel: "t", capabilities: [] })
          .pipe(Effect.exit, Effect.forkScoped);

        const request = yield* takeTag("Request");
        yield* TestClock.adjust(Duration.millis(20));
        yield* takeTag("Ping");
        const whileWaiting = pings();

        // Answer the hello with a failure Exit: the reply is no longer due.
        yield* peer.sendJson(
          JSON.stringify(
            ResponseExitDieEncoded({ requestId: RequestId(request.id!), encodedDefect: "no" })
          )
        );
        yield* Fiber.join(hello);
        const afterReply = pings();
        yield* TestClock.adjust(Duration.millis(100));
        const later = pings();

        // A second request the peer never answers: lost after 3 silent intervals.
        const losing = yield* connection.lost.pipe(Effect.exit, Effect.forkScoped);
        yield* connection.client
          .hello({ clientName: "t", clientVersion: "0", deviceLabel: "t", capabilities: [] })
          .pipe(Effect.forkScoped);
        yield* takeTag("Request");

        for (let i = 0; i < 4; i++) yield* TestClock.adjust(Duration.millis(20));
        const lost = yield* Fiber.join(losing);

        return { whileWaiting, afterReply, later, lost };
      })
    );

    expect(result.whileWaiting).toBe(1);
    expect(result.later).toBe(result.afterReply);
    expect(Exit.isFailure(result.lost)).toBe(true);
  });

  test("a late wake of the Client's own timer pings before declaring the peer lost", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { connection, pings, takeTag } = yield* silentPeer();
        const losing = yield* connection.lost.pipe(Effect.exit, Effect.forkScoped);

        yield* connection.client
          .hello({ clientName: "t", clientVersion: "0", deviceLabel: "t", capabilities: [] })
          .pipe(Effect.forkScoped);

        yield* takeTag("Request");
        // Advance 5 intervals in one jump, as a starved runner or a sleeping Mac does.
        yield* TestClock.adjust(Duration.millis(100));
        yield* takeTag("Ping");
        yield* TestClock.adjust(Duration.millis(20));
        const lost = yield* Fiber.join(losing);

        return { pingsBeforeLost: pings(), lost };
      })
    );

    expect(result.pingsBeforeLost).toBeGreaterThan(0);
    expect(Exit.isFailure(result.lost)).toBe(true);
  });

  // ENG-1821: opening the Mobile App after 45 s away dropped a link that worked.
  test.each([
    { ping: "answered", answeredBefore: true },
    { ping: "still in flight", answeredBefore: false },
  ])(
    "a live link outlasts a suspension that began with its ping $ping",
    async ({ answeredBefore }) => {
      const states = await run(
        withSuspension((suspend) =>
          Effect.gen(function* () {
            const { connection, peer, takeTag } = yield* silentPeer({ keepAliveStreams: true });
            const losing = yield* connection.lost.pipe(Effect.exit, Effect.forkScoped);
            const alive = () => losing.pollUnsafe() === undefined;

            // The pong answers every ping so far; the round trip shows the Client has read it.
            const answer = Effect.gen(function* () {
              const read = yield* connection.roundTrip.pipe(Effect.forkScoped);

              yield* takeTag("Ping");
              yield* peer.sendJson(JSON.stringify(constPong));
              yield* Fiber.join(read);
            });

            yield* Stream.runDrain(connection.client.subscribeHost({ afterSequence: null })).pipe(
              Effect.forkScoped
            );
            yield* takeTag("Request");
            yield* TestClock.adjust(Duration.millis(20));
            yield* takeTag("Ping");

            if (answeredBefore) yield* answer;

            suspend(400);
            yield* TestClock.adjust(Duration.millis(20));
            const onWaking = alive();

            yield* answer;
            yield* TestClock.adjust(Duration.millis(20));

            return { onWaking, later: alive() };
          })
        )
      );

      expect(states).toEqual({ onWaking: true, later: true });
    }
  );
});

// ENG-941: a Teammate's refused request reached the app as a schema defect with a stack trace.
describe("a Teammate's connection", () => {
  const refusal = JSON.stringify(
    Schema.encodeSync(NotShared)(new NotShared({ what: "terminal.open" }))
  );

  const refused = (connect: typeof connectRpc) =>
    run(
      Effect.gen(function* () {
        const { connection, peer, takeTag } = yield* silentPeer({ pingIntervalMs: 2000 }, connect);

        const open = yield* connection.client["terminal.open"]({
          cwd: "/repo",
          cols: 80,
          rows: 24,
          argv: null,
        }).pipe(Effect.exit, Effect.forkScoped);

        const request = yield* takeTag("Request");

        // The Share gate's refusal as the Host encodes it: a failed Exit in place of the defect.
        const died = JSON.stringify(
          ResponseExitDieEncoded({ requestId: RequestId(request.id!), encodedDefect: null })
        );

        yield* peer.sendJson(
          died.replace(/\{"_tag":"Die"[^}]*\}/, `{"_tag":"Fail","error":${refusal}}`)
        );

        return yield* Fiber.join(open);
      })
    );

  test("reads the Share gate's refusal as a failure with its tag, where the owner's group can't", async () => {
    const [teammate, owner] = [await refused(connectTeammateRpc), await refused(connectRpc)];

    const failure = (exit: typeof teammate) =>
      Exit.isFailure(exit) ? Option.getOrNull(Exit.findErrorOption(exit)) : null;

    expect<unknown>(failure(teammate)).toEqual(new NotShared({ what: "terminal.open" }));
    expect(failure(owner)).toBeNull();
  });
});
