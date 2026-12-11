import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Cause, Deferred, Effect, Exit, Fiber, Queue, Scope, Stream } from "effect";
import { encodeBlobFrame, encodeJsonFrame } from "./frame.ts";
import {
  BlobError,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- *.tear.ts test file driving scoped factory (no Layer exists)
  makeWire,
  type TakeStreamOptions,
  type TransportError,
  type Wire,
} from "./wire.ts";

const MAX_BLOB_BYTES = 12;

const MAX_BUFFERED = 24;

const MAX_INCOMING = 4;

const IDLE_TIMEOUT_MS = 200;

const UNCLAIMED_TTL_MS = 300;

const STREAM_MAX_UNREAD = 8;

const BLOB_IDS = ["b0", "b1", "b2"] as const;

type WireAction =
  | { readonly op: "chunk"; readonly id: string; readonly len: number }
  | { readonly op: "final"; readonly id: string; readonly len: number }
  | { readonly op: "abort"; readonly id: string; readonly final: boolean }
  | { readonly op: "takeBlob"; readonly id: string }
  | {
      readonly op: "takeStream";
      readonly id: string;
      readonly longLived: boolean;
      readonly maxUnread: number | null;
      readonly run: boolean;
    }
  | { readonly op: "pullStream"; readonly id: string }
  | { readonly op: "interrupt"; readonly id: string }
  | { readonly op: "advance"; readonly ms: number };

interface ActReply {
  readonly ok: boolean;
}

interface ConsumerSnap {
  readonly id: string;
  readonly kind: "whole" | "stream";
  readonly longLived: boolean;
  readonly maxUnread: number | null;
  readonly started: boolean;
  readonly paused: boolean;
  readonly status: "running" | "done" | "failed" | "interrupted" | "unrun";
  readonly errorReason: string | null;
  readonly receivedBytes: number;
  readonly creditedBytes: number;
}

interface WireSnap {
  readonly nowMs: number;
  readonly bufferedBlobBytes: number;
  readonly incomingBlobs: number;
  readonly wireClosed: boolean;
  readonly consumers: ReadonlyArray<ConsumerSnap>;
}

interface ConsumerEntry {
  readonly id: string;
  readonly kind: "whole" | "stream";
  readonly longLived: boolean;
  readonly maxUnread: number | null;
  readonly started: boolean;
  fiber: Fiber.Fiber<void, never> | null;
  gate: Deferred.Deferred<void> | null;
  paused: boolean;
  status: "running" | "done" | "failed" | "interrupted" | "unrun";
  errorReason: string | null;
  receivedBytes: number;
  creditedBytes: number;
}

class WireApp {
  readonly scope: Scope.Closeable;
  readonly incoming: Queue.Queue<Uint8Array, TransportError | Cause.Done>;
  readonly wire: Wire;
  readonly consumers = new Map<string, ConsumerEntry>();
  private readonly senderEnded = new Set<string>();
  private readonly barriers: Array<Deferred.Deferred<void>> = [];
  wireClosed = false;

  private constructor(
    scope: Scope.Closeable,
    incoming: Queue.Queue<Uint8Array, TransportError | Cause.Done>,
    wire: Wire
  ) {
    this.scope = scope;
    this.incoming = incoming;
    this.wire = wire;
  }

  static async create(): Promise<WireApp> {
    const scope = Scope.makeUnsafe();

    const incoming = await Effect.runPromise(
      Queue.unbounded<Uint8Array, TransportError | Cause.Done>()
    );

    let holder: WireApp | null = null;

    const wire = await Effect.runPromise(
      makeWire(
        {
          incoming: Stream.fromQueue(incoming),
          write: () => Effect.void,
          close: Effect.void,
        },
        () =>
          Effect.sync(() => {
            const d = holder?.barriers.shift();

            if (d !== undefined) Deferred.doneUnsafe(d, Effect.void);
          }),
        {
          maxBlobBytes: MAX_BLOB_BYTES,
          maxBufferedBlobBytes: MAX_BUFFERED,
          maxIncomingBlobs: MAX_INCOMING,
          blobIdleTimeoutMs: IDLE_TIMEOUT_MS,
          unclaimedBlobTtlMs: UNCLAIMED_TTL_MS,
        }
      ).pipe(Effect.provideService(Scope.Scope, scope))
    );

    const app = new WireApp(scope, incoming, wire);
    holder = app;

    Effect.runFork(
      wire.closed.pipe(
        Effect.onExit(() =>
          Effect.sync(() => {
            app.wireClosed = true;

            while (app.barriers.length > 0) {
              Deferred.doneUnsafe(app.barriers.shift()!, Effect.void);
            }
          })
        ),
        Effect.ignore
      )
    );

    return app;
  }

  private async syncWire(): Promise<void> {
    if (this.wireClosed) return;
    const d = Deferred.makeUnsafe<void>();
    this.barriers.push(d);
    Queue.offerUnsafe(this.incoming, encodeJsonFrame("sync"));
    await Effect.runPromise(Deferred.await(d));
    await this.flushMicrotasks();
  }

  private async flushMicrotasks(rounds = 8): Promise<void> {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
  }

  private async sendBlobFrame(
    id: string,
    payload: Uint8Array,
    final: boolean,
    aborted: boolean,
    markEnded: boolean
  ): Promise<ActReply> {
    if (this.wireClosed || this.senderEnded.has(id)) return { ok: false };

    if (markEnded) this.senderEnded.add(id);
    Queue.offerUnsafe(this.incoming, encodeBlobFrame(id, payload, final, aborted));
    await this.syncWire();

    return { ok: true };
  }

  private async startTakeBlob(id: string): Promise<ActReply> {
    if (this.consumers.has(id)) return { ok: false };

    const entry: ConsumerEntry = {
      id,
      kind: "whole",
      longLived: false,
      maxUnread: null,
      started: true,
      fiber: null,
      gate: null,
      paused: false,
      status: "running",
      errorReason: null,
      receivedBytes: 0,
      creditedBytes: 0,
    };

    this.consumers.set(id, entry);
    entry.fiber = Effect.runFork(
      this.wire.takeBlob(id).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) {
              entry.receivedBytes = exit.value.byteLength;
              entry.status = "done";
            } else if (Cause.hasInterrupts(exit.cause)) {
              entry.status = "interrupted";
            } else {
              const err = Cause.squash(exit.cause);
              entry.status = "failed";
              entry.errorReason = err instanceof BlobError ? err.reason : "unknown";
            }
          })
        ),
        Effect.ignore
      )
    );
    await this.flushMicrotasks();

    return { ok: true };
  }

  private async startTakeStream(
    action: Extract<WireAction, { readonly op: "takeStream" }>
  ): Promise<ActReply> {
    if (this.consumers.has(action.id)) return { ok: false };

    const entry: ConsumerEntry = {
      id: action.id,
      kind: "stream",
      longLived: action.longLived,
      maxUnread: action.maxUnread,
      started: action.run,
      fiber: null,
      gate: null,
      paused: false,
      status: action.run ? "running" : "unrun",
      errorReason: null,
      receivedBytes: 0,
      creditedBytes: 0,
    };

    const onConsumed = (bytes: number) => {
      entry.creditedBytes += bytes;
    };

    const opts: TakeStreamOptions =
      action.maxUnread === null
        ? { longLived: action.longLived, onConsumed }
        : { longLived: action.longLived, maxUnread: action.maxUnread, onConsumed };

    const stream = this.wire.takeBlobStream(action.id, opts);
    this.consumers.set(action.id, entry);

    if (action.run) {
      entry.fiber = Effect.runFork(
        stream.pipe(
          Stream.runForEach((chunk) =>
            Effect.gen(function* () {
              entry.receivedBytes += chunk.byteLength;
              const gate = Deferred.makeUnsafe<void>();
              entry.gate = gate;
              entry.paused = true;
              yield* Deferred.await(gate);
            })
          ),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              entry.paused = false;
              entry.gate = null;

              if (Exit.isSuccess(exit)) {
                entry.status = "done";
              } else if (Cause.hasInterrupts(exit.cause)) {
                entry.status = "interrupted";
              } else {
                const err = Cause.squash(exit.cause);
                entry.status = "failed";
                entry.errorReason = err instanceof BlobError ? err.reason : "unknown";
              }
            })
          ),
          Effect.ignore
        )
      );
    }

    await this.flushMicrotasks();

    return { ok: true };
  }

  async apply(action: WireAction, advanceMs: (ms: number) => Promise<void>): Promise<ActReply> {
    switch (action.op) {
      case "chunk":
        return this.sendBlobFrame(
          action.id,
          new Uint8Array(action.len).fill(0x41),
          false,
          false,
          false
        );
      case "final":
        return this.sendBlobFrame(
          action.id,
          new Uint8Array(action.len).fill(0x42),
          true,
          false,
          true
        );
      case "abort":
        return this.sendBlobFrame(action.id, new Uint8Array(), action.final, true, true);
      case "takeBlob":
        return this.startTakeBlob(action.id);
      case "takeStream":
        return this.startTakeStream(action);
      case "pullStream": {
        const entry = this.consumers.get(action.id);

        if (entry?.gate === null || entry === undefined) return { ok: false };
        const gate = entry.gate;
        entry.gate = null;
        entry.paused = false;
        Deferred.doneUnsafe(gate, Effect.void);
        await this.flushMicrotasks();

        return { ok: true };
      }

      case "interrupt": {
        const entry = this.consumers.get(action.id);

        if (entry?.fiber === null || entry === undefined) return { ok: false };
        await Effect.runPromise(Fiber.interrupt(entry.fiber));
        await this.flushMicrotasks();

        return { ok: true };
      }

      case "advance": {
        await advanceMs(action.ms);
        await this.flushMicrotasks();

        return { ok: true };
      }
    }
  }

  observe(nowMs: number): WireSnap {
    const stats = this.wire.stats();

    return {
      nowMs,
      bufferedBlobBytes: stats.bufferedBlobBytes,
      incomingBlobs: stats.incomingBlobs,
      wireClosed: this.wireClosed,
      consumers: [...this.consumers.values()].map((c) => ({
        id: c.id,
        kind: c.kind,
        longLived: c.longLived,
        maxUnread: c.maxUnread,
        started: c.started,
        paused: c.paused,
        status: c.status,
        errorReason: c.errorReason,
        receivedBytes: c.receivedBytes,
        creditedBytes: c.creditedBytes,
      })),
    };
  }

  async close(): Promise<void> {
    for (const c of this.consumers.values()) {
      if (c.fiber !== null) await Effect.runPromise(Fiber.interrupt(c.fiber));
    }

    await Effect.runPromise(Scope.close(this.scope, Exit.void));
  }
}

const wireHost = host<WireApp, WireAction, ActReply, WireSnap>({
  clock: "virtual",
  open: () => WireApp.create(),
  act: (app, action, ctx) => app.apply(action, (ms) => ctx.clock!.advanceMs(ms)),
  observe: (app, ctx) => app.observe(ctx.clock!.nowMs()),
  close: (app) => app.close(),
});

interface BlobModel {
  sentFinal: boolean;
  sentAborted: boolean;
  totalSent: number;
  buffered: number;
  claimed: boolean;
  maxUnread: number | null;
  longLived: boolean;
  exceededMaxUnread: boolean;
  everTouched: boolean;
  /** Claimed by a Stream never run: the sweep may still drop the entry. */
  unrunClaim: boolean;
  claimStep: number;
  /** A lower bound of the entry's `touched`; the sweep drops nothing touched within the TTL. */
  lastTouchMs: number;
  /** An earlier frame or timeout may have failed it, so frames may no longer touch it. */
  mayHaveFailed: boolean;
  /** The sweep may have dropped the entry, so later frames may have restarted it empty. */
  mayHaveExpired: boolean;
}

interface ModelState {
  blobs: Record<string, BlobModel>;
  drainedAtMs: number | null;
  /** An upper bound of the virtual clock: every advance so far, even one racing this step. */
  clockMaxMs: number;
}

const emptyBlob = (): BlobModel => ({
  sentFinal: false,
  sentAborted: false,
  totalSent: 0,
  buffered: 0,
  claimed: false,
  maxUnread: null,
  longLived: false,
  exceededMaxUnread: false,
  everTouched: false,
  unrunClaim: false,
  claimStep: -1,
  lastTouchMs: 0,
  mayHaveFailed: false,
  mayHaveExpired: false,
});

const allDrained = (state: ModelState, snap: WireSnap): boolean => {
  const anyActiveConsumer = snap.consumers.some((c) => c.status === "running");

  if (anyActiveConsumer) return false;

  for (const id of BLOB_IDS) {
    const b = state.blobs[id]!;

    if (b.everTouched && !b.sentFinal && !b.sentAborted) return false;
  }

  return true;
};

const recordBytesSent = (b: BlobModel, snap: WireSnap, id: string, len: number): void => {
  // A pull in the same step may credit what was delivered, never more: bound credit by delivery.
  const delivered = snap.consumers.find((c) => c.id === id)?.receivedBytes ?? 0;

  if (b.maxUnread !== null && b.totalSent - delivered + len > b.maxUnread) {
    b.exceededMaxUnread = true;
  }

  b.totalSent += len;
};

/** The sweep drops only an unclaimed or never-run entry, untouched for over the TTL. */
const noteMayExpire = (state: ModelState, b: BlobModel, step: number): void => {
  const sweepable = !b.claimed || b.unrunClaim || b.claimStep === step;

  if (b.everTouched && sweepable && state.clockMaxMs - b.lastTouchMs > UNCLAIMED_TTL_MS)
    b.mayHaveExpired = true;
};

/** The idle timeout fails a receiving entry untouched for over its timeout; it stops frames touching it. */
const noteMayTimeOut = (state: ModelState, b: BlobModel): void => {
  const idles = !(b.claimed && b.longLived);

  if (b.everTouched && idles && state.clockMaxMs - b.lastTouchMs > IDLE_TIMEOUT_MS)
    b.mayHaveFailed = true;
};

const applyAdvanceModel = (state: ModelState, snap: WireSnap, step: number, ms: number): void => {
  state.clockMaxMs = Math.max(state.clockMaxMs, snap.nowMs) + ms;

  if (allDrained(state, snap) && state.drainedAtMs === null) state.drainedAtMs = snap.nowMs;

  for (const id of BLOB_IDS) {
    noteMayTimeOut(state, state.blobs[id]!);
    noteMayExpire(state, state.blobs[id]!, step);
  }
};

/** Whether `len` more bytes could breach a blob, buffer or window limit, failing the entry. */
const mayBreach = (state: ModelState, snap: WireSnap, b: BlobModel, len: number): boolean => {
  const buffered = BLOB_IDS.reduce((sum, id) => {
    const delivered = snap.consumers.find((c) => c.id === id)?.receivedBytes ?? 0;

    return sum + Math.max(0, state.blobs[id]!.totalSent - delivered);
  }, 0);

  return (
    (!(b.claimed && b.longLived) && b.totalSent + len > MAX_BLOB_BYTES) ||
    buffered + len > MAX_BUFFERED ||
    b.exceededMaxUnread
  );
};

const applySenderAction = (
  state: ModelState,
  b: BlobModel,
  snap: WireSnap,
  action: Extract<WireAction, { readonly op: "chunk" | "final" | "abort" }>
): void => {
  if (b.sentFinal || b.sentAborted) return;

  // A frame touches the entry only while it is receiving; a failed one keeps its own, later touch.
  if (!b.mayHaveFailed) b.lastTouchMs = snap.nowMs;

  if (action.op !== "abort" && mayBreach(state, snap, b, action.len)) b.mayHaveFailed = true;

  if (action.op === "chunk") {
    recordBytesSent(b, snap, action.id, action.len);
  } else if (action.op === "final") {
    recordBytesSent(b, snap, action.id, action.len);
    b.sentFinal = true;
  } else {
    b.sentAborted = true;

    if (action.final) b.sentFinal = true;
  }
};

const applyClaimAction = (
  b: BlobModel,
  snap: WireSnap,
  step: number,
  action: Extract<WireAction, { readonly op: "takeBlob" | "takeStream" }>
): void => {
  if (b.claimed) return;
  b.claimed = true;
  b.claimStep = step;
  b.lastTouchMs = snap.nowMs;

  if (action.op !== "takeStream") return;
  b.maxUnread = action.maxUnread;
  b.longLived = action.longLived;
  b.unrunClaim = !action.run;

  if (action.maxUnread !== null && b.totalSent > action.maxUnread) b.exceededMaxUnread = true;
};

const applyModelAction = (
  state: ModelState,
  snap: WireSnap,
  step: number,
  action: WireAction
): void => {
  if (action.op === "advance") {
    applyAdvanceModel(state, snap, step, action.ms);

    return;
  }

  state.drainedAtMs = null;
  state.clockMaxMs = Math.max(state.clockMaxMs, snap.nowMs);
  const b = state.blobs[action.id]!;
  // An advance in this step may have run first: check against every advance seen so far.
  noteMayTimeOut(state, b);
  noteMayExpire(state, b, step);

  if (!b.everTouched) b.lastTouchMs = snap.nowMs;
  b.everTouched = true;

  if (action.op === "chunk" || action.op === "final" || action.op === "abort") {
    applySenderAction(state, b, snap, action);
  } else if (action.op === "takeBlob" || action.op === "takeStream") {
    applyClaimAction(b, snap, step, action);
  }
};

const checkConsumer = (c: ConsumerSnap, b: Readonly<BlobModel>): void => {
  if (c.status === "done" && !b.sentAborted && !b.mayHaveExpired) {
    expect(c.receivedBytes, "completed-consumer-got-all-sent-bytes").toEqual(b.totalSent);

    if (c.kind === "stream") {
      expect(c.creditedBytes, "completed-stream-credited-all-bytes").toEqual(c.receivedBytes);
    }
  }

  if (c.maxUnread === null) return;
  const uncreditedDelivered = c.receivedBytes - c.creditedBytes;
  assert(
    uncreditedDelivered <= c.maxUnread,
    "delivered-uncredited-within-max-unread",
    `${c.id}: delivered=${c.receivedBytes} credited=${c.creditedBytes} maxUnread=${c.maxUnread}`
  );

  // An expired entry restarts empty, so bytes sent before it no longer count against the window.
  if (b.exceededMaxUnread && !b.mayHaveExpired) {
    assert(
      c.status !== "done",
      "max-unread-never-exceeded-silently",
      `${c.id}: stream finished cleanly after exceeding maxUnread=${c.maxUnread}`
    );
  }
};

export default test<WireAction, ModelState, { wire: typeof wireHost }>({
  id: "wire-incoming-blobs",
  maxSteps: 18,
  concurrency: 2,
  hosts: { wire: wireHost },
  state: () => ({
    blobs: Object.fromEntries(BLOB_IDS.map((id) => [id, emptyBlob()])),
    drainedAtMs: null,
    clockMaxMs: 0,
  }),
  choices(w): Choice<WireAction>[] {
    const snap = w.snapshots.wire;

    if (snap.wireClosed) return [];
    const out: Choice<WireAction>[] = [];

    for (const id of BLOB_IDS) {
      const b = w.state.blobs[id]!;
      const consumer = snap.consumers.find((c) => c.id === id);

      if (!b.sentFinal && !b.sentAborted) {
        out.push(choice<WireAction>({ op: "chunk", id, len: 3 }, 2));
        out.push(choice<WireAction>({ op: "chunk", id, len: 6 }, 2));
        out.push(choice<WireAction>({ op: "final", id, len: 0 }, 2));
        out.push(choice<WireAction>({ op: "final", id, len: 4 }, 2));
        out.push(choice<WireAction>({ op: "abort", id, final: true }, 1));
        out.push(choice<WireAction>({ op: "abort", id, final: false }, 1));
      }

      if (!b.claimed && consumer === undefined) {
        out.push(choice<WireAction>({ op: "takeBlob", id }, 2));
        out.push(
          choice<WireAction>(
            { op: "takeStream", id, longLived: true, maxUnread: STREAM_MAX_UNREAD, run: true },
            2
          )
        );
        out.push(
          choice<WireAction>(
            { op: "takeStream", id, longLived: false, maxUnread: STREAM_MAX_UNREAD, run: true },
            1
          )
        );
        out.push(
          choice<WireAction>(
            { op: "takeStream", id, longLived: false, maxUnread: null, run: false },
            1
          )
        );
        out.push(
          choice<WireAction>(
            { op: "takeStream", id, longLived: true, maxUnread: STREAM_MAX_UNREAD, run: false },
            1
          )
        );
      }

      if (consumer !== undefined && consumer.status === "running") {
        if (consumer.paused) out.push(choice<WireAction>({ op: "pullStream", id }, 3));
        out.push(choice<WireAction>({ op: "interrupt", id }, 2));
      }
    }

    out.push(choice<WireAction>({ op: "advance", ms: 100 }, 2));
    out.push(choice<WireAction>({ op: "advance", ms: 700 }, 2));

    return out;
  },
  act(w, action) {
    applyModelAction(w.state, w.snapshots.wire, w.step, action);
    w.hosts.wire.send(action);
  },
  check(w) {
    const snap = w.snapshots.wire;

    expect(snap.wireClosed, "wire-stays-open-under-blob-cap").toEqual(false);
    assert(
      snap.bufferedBlobBytes >= 0,
      "buffered-bytes-non-negative",
      `bufferedBlobBytes=${snap.bufferedBlobBytes}`
    );
    assert(
      snap.bufferedBlobBytes <= MAX_BUFFERED,
      "buffered-bytes-within-limit",
      `bufferedBlobBytes=${snap.bufferedBlobBytes} > ${MAX_BUFFERED}`
    );
    assert(
      snap.incomingBlobs >= 0 && snap.incomingBlobs <= MAX_INCOMING,
      "incoming-blobs-within-cap",
      `incomingBlobs=${snap.incomingBlobs}`
    );

    if (snap.incomingBlobs === 0) {
      expect(snap.bufferedBlobBytes, "empty-map-has-zero-buffered-bytes").toEqual(0);
    }

    for (const c of snap.consumers) checkConsumer(c, w.state.blobs[c.id]!);

    const maxPossibleBuffered = BLOB_IDS.reduce((sum, id) => {
      const b = w.state.blobs[id]!;
      const c = snap.consumers.find((x) => x.id === id);
      const delivered = c?.receivedBytes ?? 0;

      return sum + Math.max(0, b.totalSent - delivered);
    }, 0);

    assert(
      snap.bufferedBlobBytes <= maxPossibleBuffered,
      "buffered-at-most-unconsumed-sent",
      `buffered=${snap.bufferedBlobBytes} > maxPossible=${maxPossibleBuffered}`
    );

    // Once every blob has finished arriving, no consumer is running, and idle timeout + unclaimed
    // TTL + sweep interval have elapsed, the entry map and bufferedBytes must both be zero.
    if (
      allDrained(w.state, snap) &&
      w.state.drainedAtMs !== null &&
      snap.nowMs - w.state.drainedAtMs >= IDLE_TIMEOUT_MS + UNCLAIMED_TTL_MS + 100
    ) {
      expect(snap.incomingBlobs, "entry-map-empties-once-drained").toEqual(0);
      expect(snap.bufferedBlobBytes, "buffered-bytes-zero-once-drained").toEqual(0);
    }
  },
});
