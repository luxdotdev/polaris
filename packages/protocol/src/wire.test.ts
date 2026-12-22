import { describe, expect, spyOn, test } from "bun:test";
import { type Cause, Deferred, Effect, Exit, Fiber, Queue, Stream } from "effect";
import { type ByteTransport, makeWire, TransportError, type WireClock } from "./wire.ts";

type Pipe = Queue.Queue<Uint8Array, TransportError | Cause.Done>;

/** Deterministic clock for `makeWire`'s expiry and idle sweeps. */
const manualWireClock = () => {
  let time = 0;
  let nextId = 1;
  const timers = new Map<number, { readonly at: number; readonly fn: () => void }>();

  const clock: WireClock = {
    now: () => time,
    schedule: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: time + ms, fn });

      return () => {
        timers.delete(id);
      };
    },
  };

  const advance = (ms: number): void => {
    const target = time + ms;

    while (true) {
      let earliestId: number | undefined;
      let earliestAt = Infinity;

      for (const [id, entry] of timers) {
        if (entry.at <= target && entry.at < earliestAt) {
          earliestAt = entry.at;
          earliestId = id;
        }
      }

      if (earliestId === undefined) break;
      const entry = timers.get(earliestId)!;
      timers.delete(earliestId);
      time = entry.at;
      entry.fn();
    }

    time = target;
  };

  return { clock, advance, now: () => time };
};

/** Two in-memory transports wired back to back. `aLog` records what side A wrote. */
const makePair = (onAWrite?: (bytes: Uint8Array, index: number) => Effect.Effect<void>) =>
  Effect.gen(function* () {
    const aToB: Pipe = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();
    const bToA: Pipe = yield* Queue.unbounded<Uint8Array, TransportError | Cause.Done>();

    const side = (
      inbox: Pipe,
      outbox: Pipe,
      log: Array<Uint8Array>,
      hook?: (bytes: Uint8Array, index: number) => Effect.Effect<void>
    ): ByteTransport => ({
      incoming: Stream.fromQueue(inbox),
      write: (bytes) =>
        Effect.suspend(() => {
          const index = log.length;
          const runHook = hook ? hook(bytes, index) : Effect.void;

          return Effect.andThen(
            runHook,
            Effect.sync(() => {
              log.push(bytes);
              Queue.offerUnsafe(outbox, bytes);
            })
          );
        }),
      close: Effect.sync(() => {
        Queue.endUnsafe(outbox);
      }),
    });

    const aLog: Array<Uint8Array> = [];

    return { a: side(bToA, aToB, aLog, onAWrite), b: side(aToB, bToA, []), aLog };
  });

const bytes = (n: number, seed = 0) => Uint8Array.from({ length: n }, (_, i) => (i + seed) % 251);

const run = <A, E>(effect: Effect.Effect<A, E, import("effect").Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("wire", () => {
  test("blobs transfer in WebViews without crypto.randomUUID", async () => {
    const uuid = spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw new Error("randomUUID needs a secure context");
    });

    try {
      const received = await run(
        Effect.gen(function* () {
          const { a, b } = yield* makePair();
          const sender = yield* makeWire(a, () => Effect.void);
          const receiver = yield* makeWire(b, () => Effect.void);
          const id = yield* sender.offerBlob(new Uint8Array([1, 2, 3]));

          return yield* receiver.takeBlob(id);
        })
      );

      expect(received).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      uuid.mockRestore();
    }
  });

  test("a final JSON reply can wait for its write before the transport closes", async () => {
    await run(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { a, b, aLog } = yield* makePair();

        const wire = yield* makeWire(
          {
            ...a,
            write: (bytes) =>
              Effect.andThen(
                Deferred.succeed(entered, undefined),
                Effect.andThen(Deferred.await(release), a.write(bytes))
              ),
          },
          () => Effect.void
        );

        yield* makeWire(b, () => Effect.void);
        let finished = false;

        const send = yield* wire.sendJson("final", { awaitWritten: true }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              finished = true;
            })
          ),
          Effect.forkScoped
        );

        yield* Deferred.await(entered);
        expect(finished).toBe(false);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(send);
        expect(aLog).toHaveLength(1);
        expect(finished).toBe(true);
      })
    );
  });

  test("a write failure settles a JSON write receipt", async () => {
    await run(
      Effect.gen(function* () {
        const { a } = yield* makePair();

        const wire = yield* makeWire(
          { ...a, write: () => Effect.fail(new TransportError({ message: "broken" })) },
          () => Effect.void
        );

        const sent = yield* wire.sendJson("final", { awaitWritten: true }).pipe(Effect.exit);

        expect(Exit.isFailure(sent)).toBe(true);
      })
    );
  });

  test("delivers JSON in order and blobs both ways", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { a, b } = yield* makePair();
        const receivedByB: Array<string> = [];
        const wa = yield* makeWire(a, () => Effect.void, { blobIdPrefix: "a" });

        const wb = yield* makeWire(b, (t) => Effect.sync(() => receivedByB.push(t)), {
          blobIdPrefix: "b",
        });

        const big = bytes(3 * 1024 * 1024 + 5);
        const id = yield* wa.offerBlob(big);

        for (let i = 0; i < 5; i++) yield* wa.sendJson(`{"n":${i}}`);
        const got = yield* wb.takeBlob(id);
        const back = yield* wb.offerBlob(Stream.fromIterable([bytes(10, 1), bytes(700_000, 2)]));
        const gotBack = yield* wa.takeBlob(back);

        return { got, big, receivedByB, gotBack, stats: wb.stats() };
      })
    );

    expect(result.got).toEqual(result.big);
    expect(result.receivedByB).toEqual([0, 1, 2, 3, 4].map((n) => `{"n":${n}}`));
    expect(result.gotBack.byteLength).toBe(700_010);
    expect(result.gotBack.subarray(0, 10)).toEqual(bytes(10, 1));
    expect(result.stats.bufferedBlobBytes).toBe(0);
  });

  test("JSON frames are not stuck behind a large blob", async () => {
    const kinds = await run(
      Effect.gen(function* () {
        const firstEntered = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const allWritten = yield* Deferred.make<void>();

        const { a, b, aLog } = yield* makePair((_bytes, index) =>
          index === 0
            ? Effect.andThen(
                Deferred.succeed(firstEntered, undefined),
                Deferred.await(releaseFirst)
              )
            : Effect.void
        );

        const transportA: ByteTransport = {
          ...a,
          write: (chunk) =>
            a
              .write(chunk)
              .pipe(
                Effect.tap(() =>
                  aLog.length === 17 ? Deferred.succeed(allWritten, undefined) : Effect.void
                )
              ),
        };

        const wa = yield* makeWire(transportA, () => Effect.void);
        yield* makeWire(b, () => Effect.void);
        yield* wa.offerBlob(bytes(4 * 1024 * 1024));
        yield* Deferred.await(firstEntered);
        yield* wa.sendJson("{}");
        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Deferred.await(allWritten);

        return aLog.map((f) => f[4]);
      })
    );

    const jsonAt = kinds.indexOf(0);
    expect(kinds.length).toBe(17);
    expect(jsonAt).toBe(1);
  });

  test("rejects blobs over the limit and aborted streams", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { a, b } = yield* makePair();
        const wa = yield* makeWire(a, () => Effect.void);
        const wb = yield* makeWire(b, () => Effect.void, { maxBlobBytes: 1024 });
        const tooBig = yield* wa.offerBlob(bytes(4096));

        const failing = yield* wa.offerBlob(
          Stream.concat(Stream.succeed(bytes(10)), Stream.fail("boom"))
        );

        const e1 = yield* Effect.flip(wb.takeBlob(tooBig));
        const e2 = yield* Effect.flip(wb.takeBlob(failing));

        return [e1.reason, e2.reason];
      })
    );

    expect(result).toEqual(["too-large", "aborted"]);
  });

  test("a take times out without progress, and fails when the connection closes", async () => {
    const result = await run(
      Effect.gen(function* () {
        const clock = manualWireClock();
        const { a, b } = yield* makePair();
        const wa = yield* makeWire(a, () => Effect.void);

        const wb = yield* makeWire(b, () => Effect.void, {
          blobIdleTimeoutMs: 100,
          clock: clock.clock,
        });

        const waitingTimeout = yield* Effect.forkChild(Effect.flip(wb.takeBlob("never")));
        yield* Effect.yieldNow;
        clock.advance(150);
        const timeout = yield* Fiber.join(waitingTimeout);

        const pending = yield* Effect.forkChild(Effect.flip(wa.takeBlob("later")));
        yield* Effect.yieldNow;
        yield* b.close;
        const closed = yield* Fiber.join(pending);

        return [timeout.reason, closed.reason];
      })
    );

    expect(result).toEqual(["timeout", "closed"]);
  });

  test("takeBlobStream hands over chunks as they arrive, never the whole blob", async () => {
    const result = await run(
      Effect.gen(function* () {
        const chunkArrived = yield* Deferred.make<void>();
        const releaseRest = yield* Deferred.make<void>();

        const { a, b } = yield* makePair((_bytes, index) =>
          index === 1
            ? Effect.andThen(Deferred.succeed(chunkArrived, undefined), Deferred.await(releaseRest))
            : Effect.void
        );

        const wa = yield* makeWire(a, () => Effect.void);
        const wb = yield* makeWire(b, () => Effect.void);
        const big = bytes(3 * 1024 * 1024 + 5);
        const id = yield* wa.offerBlob(big);
        // Pause after the first chunk so the stream sees buffered data plus arriving chunks.
        yield* Deferred.await(chunkArrived);

        const reading = yield* wb.takeBlobStream(id).pipe(Stream.runCollect, Effect.forkChild);
        yield* Deferred.succeed(releaseRest, undefined);
        const chunks = yield* Fiber.join(reading);

        const got = new Uint8Array(big.byteLength);
        let at = 0;

        for (const chunk of chunks) {
          got.set(chunk, at);
          at += chunk.byteLength;
        }

        return { got, big, chunks: chunks.length, stats: wb.stats() };
      })
    );

    expect(result.got).toEqual(result.big);
    expect(result.chunks).toBeGreaterThan(1);
    expect(result.stats.bufferedBlobBytes).toBe(0);
    expect(result.stats.incomingBlobs).toBe(0);
  });

  test("takeBlobStream: a quiet blob can opt out of the idle timeout; stopping early drops the rest", async () => {
    const result = await run(
      Effect.gen(function* () {
        const clock = manualWireClock();
        const barriers = yield* Queue.unbounded<void>();
        const sendSecond = yield* Deferred.make<void>();
        const { a, b } = yield* makePair();
        const wa = yield* makeWire(a, () => Effect.void);

        const wb = yield* makeWire(b, () => Queue.offer(barriers, undefined).pipe(Effect.asVoid), {
          blobIdleTimeoutMs: 100,
          clock: clock.clock,
        });

        const barrier = Effect.andThen(wa.sendJson("barrier"), Queue.take(barriers));

        // A source that sends one chunk, stays quiet past the idle timeout, then ends.
        const quiet = yield* wa.offerBlob(
          Stream.concat(
            Stream.succeed(bytes(10)),
            Stream.fromEffect(Effect.as(Deferred.await(sendSecond), bytes(5)))
          )
        );

        const receivedFiber = yield* wb.takeBlobStream(quiet, { idleTimeout: false }).pipe(
          Stream.runFold(
            () => 0,
            (n, chunk) => n + chunk.byteLength
          ),
          Effect.forkChild
        );

        yield* barrier;
        clock.advance(300);
        yield* Deferred.succeed(sendSecond, undefined);
        const received = yield* Fiber.join(receivedFiber);

        const timedOutFiber = yield* Effect.forkChild(
          Effect.flip(Stream.runDrain(wb.takeBlobStream("never")))
        );

        yield* Effect.yieldNow;
        clock.advance(150);
        const timedOut = yield* Fiber.join(timedOutFiber);

        // Stop after the first chunk of a large blob: the rest is dropped as it arrives.
        const large = yield* wa.offerBlob(bytes(4 * 1024 * 1024));
        yield* wb.takeBlobStream(large).pipe(Stream.take(1), Stream.runDrain);
        // Wait for all remaining blob chunks to flush through `wa` and `wb`.
        yield* barrier;

        return { received, timedOut: timedOut.reason, stats: wb.stats() };
      })
    );

    expect(result.received).toBe(15);
    expect(result.timedOut).toBe("timeout");
    expect(result.stats.bufferedBlobBytes).toBe(0);
  });

  test("a long-lived blob stream carries more than maxBlobBytes in total and never idles out", async () => {
    const result = await run(
      Effect.gen(function* () {
        const clock = manualWireClock();
        const barriers = yield* Queue.unbounded<void>();
        const resumeAfterPause = yield* Deferred.make<void>();
        const { a, b } = yield* makePair();
        const wa = yield* makeWire(a, () => Effect.void);

        const wb = yield* makeWire(b, () => Queue.offer(barriers, undefined).pipe(Effect.asVoid), {
          maxBlobBytes: 1024,
          blobIdleTimeoutMs: 100,
          clock: clock.clock,
        });

        // 4 KiB in total through a 1 KiB limit, with a pause past the idle timeout in the middle.
        const source = Stream.concat(
          Stream.fromIterable(Array.from({ length: 2 }, () => bytes(1024))),
          Stream.fromEffect(Effect.as(Deferred.await(resumeAfterPause), bytes(2048)))
        );

        const tunnel = yield* wa.offerBlob(source);

        const carriedFiber = yield* wb.takeBlobStream(tunnel, { longLived: true }).pipe(
          Stream.runFold(
            () => 0,
            (n, chunk) => n + chunk.byteLength
          ),
          Effect.forkChild
        );

        yield* wa.sendJson("barrier");
        yield* Queue.take(barriers);
        clock.advance(300);
        yield* Deferred.succeed(resumeAfterPause, undefined);
        const carried = yield* Fiber.join(carriedFiber);

        // The same source as an ordinary stream take still fails the limit.
        const ordinary = yield* wa.offerBlob(Stream.fromIterable([bytes(1024), bytes(1024)]));
        const limited = yield* Effect.flip(Stream.runDrain(wb.takeBlobStream(ordinary)));

        return { carried, limited: limited.reason };
      })
    );

    expect(result).toEqual({ carried: 4096, limited: "too-large" });
  });

  test("closed fails on malformed input", async () => {
    const err = await run(
      Effect.gen(function* () {
        const t: ByteTransport = {
          incoming: Stream.succeed(Uint8Array.of(0, 0, 0, 1, 9)),
          write: () => Effect.void,
          close: Effect.void,
        };

        const w = yield* makeWire(t, () => Effect.void);

        return yield* Effect.flip(w.closed);
      })
    );

    expect(err._tag).toBe("TransportError");
  });

  test("a windowed take rejects a sender over the window at ingestion, complete or still receiving", async () => {
    const result = await run(
      Effect.gen(function* () {
        const barriers = yield* Queue.unbounded<void>();
        const frames = yield* Queue.unbounded<number>();

        const { a, b } = yield* makePair((chunk) =>
          Queue.offer(frames, chunk[4]!).pipe(Effect.asVoid)
        );

        const wa = yield* makeWire(a, () => Effect.void);
        const wb = yield* makeWire(b, () => Queue.offer(barriers, undefined).pipe(Effect.asVoid));

        const syncBlobFrames = (count: number) =>
          Effect.gen(function* () {
            for (let i = 0; i < count; i++) {
              while ((yield* Queue.take(frames)) === 0) {}
            }

            yield* wa.sendJson("barrier");
            yield* Queue.take(barriers);
          });

        // A whole blob of 200 bytes that fully arrives and completes before the consumer claims,
        // against a 100-byte window: the completed blob must still be rejected.
        const completed = yield* wa.offerBlob(bytes(200));
        yield* syncBlobFrames(1);

        const afterComplete = yield* wb
          .takeBlobStream(completed, { longLived: true, maxUnread: 100 })
          .pipe(Stream.runCollect, Effect.flip);

        // A sender that pushes 900 bytes with none consumed, stream still open: rejected as the
        // frame arrives, not only once the buffer limit or the connection cap is hit.
        const flooding = yield* wa.offerBlob(
          Stream.fromIterable([bytes(900)]).pipe(Stream.concat(Stream.never))
        );

        const whileReceiving = yield* wb
          .takeBlobStream(flooding, { longLived: true, maxUnread: 100 })
          .pipe(Stream.runCollect, Effect.flip);

        // A compliant sender inside the window still transfers whole.
        const under = yield* wa.offerBlob(bytes(80, 7));
        yield* syncBlobFrames(2);

        const total = yield* wb.takeBlobStream(under, { longLived: true, maxUnread: 100 }).pipe(
          Stream.runFold(
            () => 0,
            (n, chunk) => n + chunk.byteLength
          )
        );

        return { afterComplete, whileReceiving, total };
      })
    );

    expect(result.afterComplete.reason).toBe("too-large");
    expect(result.afterComplete.message).toContain("receive window");
    expect(result.whileReceiving.reason).toBe("too-large");
    expect(result.total).toBe(80);
  });

  test("an eager stream claim whose Stream is never run is swept, not pinned forever", async () => {
    const result = await run(
      Effect.gen(function* () {
        const clock = manualWireClock();
        const barriers = yield* Queue.unbounded<void>();
        const frames = yield* Queue.unbounded<number>();

        const { a, b } = yield* makePair((chunk) =>
          Queue.offer(frames, chunk[4]!).pipe(Effect.asVoid)
        );

        const wa = yield* makeWire(a, () => Effect.void);

        const wb = yield* makeWire(b, () => Queue.offer(barriers, undefined).pipe(Effect.asVoid), {
          blobIdleTimeoutMs: 200,
          unclaimedBlobTtlMs: 150,
          clock: clock.clock,
        });

        const id = yield* wa.offerBlob(bytes(128));
        yield* Queue.take(frames);
        yield* wa.sendJson("barrier");
        yield* Queue.take(barriers);

        // Claim the blob but drop the Stream without ever running it: the eager claim must not
        // keep it buffered past the unclaimed TTL, or a sender can pin entries against the cap.
        const _dropped = wb.takeBlobStream(id);
        const claimed = wb.stats();
        clock.advance(150);
        const beforeTtl = wb.stats();
        clock.advance(50);
        const swept = wb.stats();

        return { claimed, beforeTtl, swept };
      })
    );

    expect(result.claimed.incomingBlobs).toBe(1);
    expect(result.beforeTtl.incomingBlobs).toBe(1);
    expect(result.swept.incomingBlobs).toBe(0);
    expect(result.swept.bufferedBlobBytes).toBe(0);
  });

  test("a long-lived stream claim never run is swept while its sender still sends, and fails closed", async () => {
    const result = await run(
      Effect.gen(function* () {
        const clock = manualWireClock();
        const barriers = yield* Queue.unbounded<void>();
        const frames = yield* Queue.unbounded<number>();

        const { a, b } = yield* makePair((chunk) =>
          Queue.offer(frames, chunk[4]!).pipe(Effect.asVoid)
        );

        const wa = yield* makeWire(a, () => Effect.void);

        const wb = yield* makeWire(b, () => Queue.offer(barriers, undefined).pipe(Effect.asVoid), {
          blobIdleTimeoutMs: 200,
          unclaimedBlobTtlMs: 150,
          clock: clock.clock,
        });

        // The sender sends once and never ends: the entry stays receiving the whole time.
        const id = yield* wa.offerBlob(Stream.make(bytes(128)).pipe(Stream.concat(Stream.never)));
        yield* Queue.take(frames);
        yield* wa.sendJson("barrier");
        yield* Queue.take(barriers);

        const dropped = wb.takeBlobStream(id, { longLived: true });

        const held = ({ incomingBlobs, bufferedBlobBytes }: ReturnType<typeof wb.stats>) => ({
          incomingBlobs,
          bufferedBlobBytes,
        });

        const claimed = held(wb.stats());
        clock.advance(150);
        const atTtl = held(wb.stats());
        clock.advance(50);
        const swept = held(wb.stats());
        const late = yield* Effect.flip(Stream.runDrain(dropped));

        return { claimed, atTtl, swept, late: late.reason };
      })
    );

    expect(result.claimed).toEqual({ incomingBlobs: 1, bufferedBlobBytes: 128 });
    expect(result.atTtl).toEqual({ incomingBlobs: 1, bufferedBlobBytes: 128 });
    expect(result.swept).toEqual({ incomingBlobs: 0, bufferedBlobBytes: 0 });
    expect(result.late).toBe("closed");
  });

  test("the receive window counts bytes pulled but not yet consumed by a stalled consumer", async () => {
    const outcome = await run(
      Effect.gen(function* () {
        const barriers = yield* Queue.unbounded<void>();
        const blobFrames = yield* Queue.unbounded<void>();

        const { a, b } = yield* makePair((chunk) =>
          chunk[4] === 1 ? Queue.offer(blobFrames, undefined).pipe(Effect.asVoid) : Effect.void
        );

        const wa = yield* makeWire(a, () => Effect.void);
        const wb = yield* makeWire(b, () => Queue.offer(barriers, undefined).pipe(Effect.asVoid));

        const feed = yield* Queue.unbounded<Uint8Array, Cause.Done>();
        const id = yield* wa.offerBlob(Stream.fromQueue(feed));

        const firstConsumed = yield* Deferred.make<void>();
        const secondHeld = yield* Deferred.make<void>();
        const unstall = yield* Deferred.make<void>();
        let first = true;

        const reader = yield* Effect.forkChild(
          wb.takeBlobStream(id, { longLived: true, maxUnread: 100 }).pipe(
            Stream.runForEach(() =>
              Effect.gen(function* () {
                if (first) {
                  first = false;
                  yield* Deferred.succeed(firstConsumed, undefined);

                  return;
                }

                // Hold the large second batch without pulling again: it stays uncredited.
                yield* Deferred.succeed(secondHeld, undefined);
                yield* Deferred.await(unstall);
              })
            ),
            Effect.as("ok"),
            Effect.catch((error) => Effect.succeed(error.reason))
          )
        );

        // A small chunk the consumer consumes and credits, then a 90-byte batch it holds unread.
        yield* Queue.offer(feed, bytes(10, 1));
        yield* Queue.take(blobFrames);
        yield* Deferred.await(firstConsumed);
        yield* Queue.offer(feed, bytes(90, 2));
        yield* Queue.take(blobFrames);
        yield* Deferred.await(secondHeld);

        // 100 more against a 100-byte window while 90 sit uncredited: only 10 fit, the rest must be
        // rejected at arrival. The buggy accounting forgot the delivered 90 and accepted all of it.
        for (let i = 0; i < 10; i++) yield* Queue.offer(feed, bytes(10, 3));
        yield* Effect.sync(() => Queue.endUnsafe(feed));

        // Wait for all 10 data frames + the final empty frame to leave `wa`, then sync `wb`.
        for (let i = 0; i < 11; i++) yield* Queue.take(blobFrames);
        yield* wa.sendJson("barrier");
        yield* Queue.take(barriers);

        yield* Deferred.succeed(unstall, undefined);

        return yield* Fiber.join(reader);
      })
    );

    expect(outcome).toBe("too-large");
  });
});
