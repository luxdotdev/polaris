import { assert, choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Cause, Data, Effect, Exit, Fiber, Queue, Scope, Stream } from "effect";
import { type Feed, openFeed, type SequenceMark } from "./resume.ts";

type FeedItem = Data.TaggedEnum<{
  Snapshot: { readonly sequence: number };
  Event: { readonly sequence: number };
  Synchronized: { readonly sequence: number };
}>;

const { Snapshot, Event, $match } = Data.taggedEnum<FeedItem>();

const markItem = $match({
  Snapshot: (item): SequenceMark => ({ kind: "snapshot", sequence: item.sequence }),
  Event: (item): SequenceMark => ({ kind: "event", sequence: item.sequence }),
  Synchronized: (item): SequenceMark => ({ kind: "synchronized", sequence: item.sequence }),
});

class Disconnected {
  readonly _tag = "Disconnected";
}

class FatalFeedError {
  readonly _tag = "FatalFeedError";
}

type UpstreamError = Disconnected | FatalFeedError;

type ResumeAction =
  | { readonly op: "subscribe" }
  | { readonly op: "unsubscribe"; readonly subId: number }
  | { readonly op: "emitSnapshot"; readonly sequence: number }
  | { readonly op: "emitEvent"; readonly sequence: number }
  | { readonly op: "disconnectError" }
  | { readonly op: "disconnectInterrupt" }
  | { readonly op: "fatalError" }
  | { readonly op: "endNormally" };

interface ActReply {
  readonly ok: boolean;
}

interface ReceivedItem {
  readonly kind: "snapshot" | "event" | "synchronized";
  readonly sequence: number;
}

interface SubSnap {
  readonly id: number;
  readonly status: "active" | "done" | "failed" | "interrupted";
  readonly errorTag: string | null;
  readonly joinedAfterFatalSeq: number | null;
  readonly items: ReadonlyArray<ReceivedItem>;
}

interface ResumeSnap {
  readonly subscribersCount: number;
  readonly lastSequence: number | null;
  readonly openCount: number;
  readonly activeRuns: number;
  readonly maxConcurrentRuns: number;
  readonly overlapKind: "none" | "concurrent-subscribe" | "release-then-retain";
  readonly fatalActive: boolean;
  readonly interruptDisconnectFired: boolean;
  readonly subscribers: ReadonlyArray<SubSnap>;
}

interface UpstreamRun {
  readonly runId: number;
  readonly afterSequence: number | null;
  readonly queue: Queue.Queue<FeedItem, UpstreamError | Cause.Done>;
  closed: boolean;
}

interface SubEntry {
  readonly id: number;
  readonly fiber: Fiber.Fiber<void, never>;
  status: "active" | "done" | "failed" | "interrupted";
  errorTag: string | null;
  readonly joinedAfterFatalSeq: number | null;
  readonly items: Array<ReceivedItem>;
}

class ResumeApp {
  readonly sched = new EffectStepScheduler({ maxOpsBeforeYield: 4 });
  readonly scope: Scope.Closeable;
  readonly feed: Feed<FeedItem, UpstreamError>;
  readonly subscribers = new Map<number, SubEntry>();
  readonly runs: Array<UpstreamRun> = [];
  currentRun: UpstreamRun | null = null;
  openCount = 0;
  activeRuns = 0;
  maxConcurrentRuns = 0;
  overlapKind: "none" | "concurrent-subscribe" | "release-then-retain" = "none";
  tearingDownRuns = 0;
  fatalActive = false;
  lastFatalSeq: number | null = null;
  interruptDisconnectFired = false;
  nextSubId = 1;
  epoch = 1;

  constructor() {
    this.scope = Scope.makeUnsafe();

    const feedFiber = this.sched.fork(
      openFeed<number, FeedItem, UpstreamError>({
        source: {
          next: (minEpoch) =>
            Effect.sync(() => {
              if (minEpoch > this.epoch) this.epoch = minEpoch;

              return { epoch: this.epoch, client: this.epoch };
            }),
        },
        open: (_client, afterSequence) => this.openUpstream(afterSequence),
        mark: markItem,
        isDisconnect: (e) => e instanceof Disconnected,
        gapless: false,
        reopenDelayMs: 10,
      }).pipe(Effect.provideService(Scope.Scope, this.scope)),
      "openFeed"
    );

    this.sched.pump();
    const exit = feedFiber.pollUnsafe();

    if (exit === undefined || Exit.isFailure(exit)) throw new Error("failed to open feed");
    this.feed = exit.value;
  }

  private openUpstream(afterSequence: number | null): Stream.Stream<FeedItem, UpstreamError> {
    return Stream.unwrap(
      Effect.flatMap(Queue.unbounded<FeedItem, UpstreamError | Cause.Done>(), (queue) =>
        Effect.map(
          Effect.acquireRelease(
            Effect.sync(() => this.registerRun(afterSequence, queue)),
            (entry) => this.releaseRun(entry)
          ),
          (run) => Stream.fromQueue(run.queue)
        )
      )
    );
  }

  private registerRun(
    afterSequence: number | null,
    queue: Queue.Queue<FeedItem, UpstreamError | Cause.Done>
  ): UpstreamRun {
    const runId = ++this.openCount;
    const entry: UpstreamRun = { runId, afterSequence, queue, closed: false };
    this.runs.push(entry);
    this.currentRun = entry;
    this.activeRuns += 1;

    if (this.activeRuns > this.maxConcurrentRuns) {
      this.maxConcurrentRuns = this.activeRuns;

      if (this.activeRuns > 1) {
        this.overlapKind =
          this.tearingDownRuns > 0 ? "release-then-retain" : "concurrent-subscribe";
      }
    }

    return entry;
  }

  private releaseRun(entry: UpstreamRun): Effect.Effect<void> {
    return Effect.sync(() => {
      this.tearingDownRuns += 1;
    }).pipe(
      Effect.andThen(Effect.sleep("1 millis")),
      Effect.andThen(
        Effect.sync(() => {
          entry.closed = true;
          this.tearingDownRuns -= 1;
          this.activeRuns -= 1;

          if (this.currentRun === entry) this.currentRun = null;
        })
      )
    );
  }

  private subscribe(): ActReply {
    const id = this.nextSubId++;
    const items: Array<ReceivedItem> = [];
    const joinedAfterFatalSeq = this.fatalActive ? this.lastFatalSeq : null;

    if (this.fatalActive && this.feed.subscribers() === 0) {
      this.fatalActive = false;
    }

    let entry: SubEntry | null = null;

    const fiber = this.sched.fork(
      this.feed.stream.pipe(
        Stream.runForEach((item) =>
          Effect.sync(() => {
            const m = markItem(item);

            if (m.kind !== "ephemeral") items.push({ kind: m.kind, sequence: m.sequence });
          })
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (entry === null) return;

            if (Exit.isSuccess(exit)) {
              entry.status = "done";
            } else if (Cause.hasInterrupts(exit.cause)) {
              entry.status = "interrupted";
            } else {
              entry.status = "failed";
              const err = Cause.squash(exit.cause);
              entry.errorTag =
                err instanceof FatalFeedError
                  ? "FatalFeedError"
                  : err instanceof Disconnected
                    ? "Disconnected"
                    : "Other";
            }
          })
        ),
        Effect.ignore
      ),
      `sub:${id}`
    );

    entry = { id, fiber, status: "active", errorTag: null, joinedAfterFatalSeq, items };
    this.subscribers.set(id, entry);

    return { ok: true };
  }

  private withActiveRun(fn: (run: UpstreamRun) => void): ActReply {
    const run = this.currentRun;

    if (run === null || run.closed) return { ok: false };
    fn(run);

    return { ok: true };
  }

  dispatch(action: ResumeAction): ActReply {
    switch (action.op) {
      case "subscribe":
        return this.subscribe();
      case "unsubscribe": {
        const entry = this.subscribers.get(action.subId);

        if (entry === undefined) return { ok: false };
        this.sched.fork(Fiber.interrupt(entry.fiber), `unsub:${action.subId}`);

        return { ok: true };
      }

      case "emitSnapshot":
        return this.withActiveRun((run) =>
          Queue.offerUnsafe(run.queue, Snapshot({ sequence: action.sequence }))
        );
      case "emitEvent":
        return this.withActiveRun((run) =>
          Queue.offerUnsafe(run.queue, Event({ sequence: action.sequence }))
        );
      case "disconnectError":
        return this.withActiveRun((run) =>
          Queue.failCauseUnsafe(run.queue, Cause.fail(new Disconnected()))
        );
      case "disconnectInterrupt":
        return this.withActiveRun((run) => {
          this.interruptDisconnectFired = true;
          Queue.failCauseUnsafe(run.queue, Cause.interrupt(0));
        });
      case "fatalError":
        return this.withActiveRun((run) => {
          this.fatalActive = true;
          this.lastFatalSeq = this.feed.lastSequence();
          Queue.failCauseUnsafe(run.queue, Cause.fail(new FatalFeedError()));
        });
      case "endNormally":
        return this.withActiveRun((run) => Queue.endUnsafe(run.queue));
    }
  }

  observe(): ResumeSnap {
    return {
      subscribersCount: this.feed.subscribers(),
      lastSequence: this.feed.lastSequence(),
      openCount: this.openCount,
      activeRuns: this.activeRuns,
      maxConcurrentRuns: this.maxConcurrentRuns,
      overlapKind: this.overlapKind,
      fatalActive: this.fatalActive,
      interruptDisconnectFired: this.interruptDisconnectFired,
      subscribers: [...this.subscribers.values()].map((s) => ({
        id: s.id,
        status: s.status,
        errorTag: s.errorTag,
        joinedAfterFatalSeq: s.joinedAfterFatalSeq,
        items: [...s.items],
      })),
    };
  }

  close(): void {
    for (const sub of this.subscribers.values()) {
      this.sched.fork(Fiber.interrupt(sub.fiber), `close-sub:${sub.id}`);
    }

    this.sched.fork(Scope.close(this.scope, Exit.void), "close");
    this.sched.pump();
    this.sched.teardown();
  }
}

const resumeHost = host<ResumeApp, ResumeAction, ActReply, ResumeSnap>({
  open: () => new ResumeApp(),
  act(app, action) {
    const reply = app.dispatch(action);
    app.sched.pumpWithSleeps();

    return reply;
  },
  round(app, actions) {
    const replies = actions.map((a) => app.dispatch(a));
    app.sched.pumpWithSleeps();

    return replies;
  },
  scheduler: (app) => app.sched,
  observe: (app) => app.observe(),
  close: (app) => app.close(),
});

interface ModelState {
  nextSeq: number;
}

const checkUpstreamOverlap = (snap: ResumeSnap): void => {
  if (snap.maxConcurrentRuns > 1) {
    if (snap.overlapKind === "release-then-retain") {
      knownBug("resume-release-fast-retain-overlap", { issue: "ENG-1441" });
    }

    if (snap.overlapKind === "concurrent-subscribe") {
      knownBug("resume-concurrent-retain-double-fork", { issue: "ENG-1441" });
    }
  }

  assert(
    snap.maxConcurrentRuns <= 1,
    "single-active-upstream",
    `maxConcurrentRuns=${snap.maxConcurrentRuns}`
  );
};

const checkSubscriberItems = (sub: SubSnap): void => {
  if (sub.joinedAfterFatalSeq !== null && sub.items.length > 0) {
    const first = sub.items[0]!;

    if (first.sequence <= sub.joinedAfterFatalSeq) {
      knownBug("resume-stale-replay-after-fatal-reset", { issue: "ENG-1441" });
    }

    assert(
      first.sequence > sub.joinedAfterFatalSeq,
      "no-stale-replay-after-fatal-reset",
      `sub ${sub.id}: replayed stale sequence ${first.sequence} <= ${sub.joinedAfterFatalSeq}`
    );
  }

  let lastEventSeq: number | null = null;

  for (const item of sub.items) {
    if (item.kind === "snapshot") {
      lastEventSeq = item.sequence;
      continue;
    }

    if (item.kind !== "event") continue;

    if (lastEventSeq !== null) {
      assert(
        item.sequence > lastEventSeq,
        "subscriber-strictly-increasing-no-dupes",
        `sub ${sub.id}: saw event ${item.sequence} after ${lastEventSeq}`
      );
    }

    lastEventSeq = item.sequence;
  }
};

export default test<ResumeAction, ModelState, { feed: typeof resumeHost }>({
  id: "resume-open-feed",
  maxSteps: 16,
  concurrency: 2,
  hosts: { feed: resumeHost },
  state: () => ({ nextSeq: 1 }),
  choices(w): Choice<ResumeAction>[] {
    const snap = w.snapshots.feed;
    const out: Choice<ResumeAction>[] = [];
    const activeSubs = snap.subscribers.filter((s) => s.status === "active");

    if (snap.subscribers.length < 6) {
      out.push(choice<ResumeAction>({ op: "subscribe" }, 3));
    }

    for (const sub of activeSubs) {
      out.push(choice<ResumeAction>({ op: "unsubscribe", subId: sub.id }, 2));
    }

    if (snap.activeRuns > 0) {
      out.push(choice<ResumeAction>({ op: "emitSnapshot", sequence: w.state.nextSeq }, 2));
      out.push(choice<ResumeAction>({ op: "emitEvent", sequence: w.state.nextSeq }, 3));

      // Replay overlap (<= lastSequence) to test deduplication.
      if (snap.lastSequence !== null) {
        out.push(choice<ResumeAction>({ op: "emitEvent", sequence: snap.lastSequence }, 2));
      }

      out.push(choice<ResumeAction>({ op: "disconnectError" }, 2));
      out.push(choice<ResumeAction>({ op: "disconnectInterrupt" }, 1));
      out.push(choice<ResumeAction>({ op: "fatalError" }, 1));
      out.push(choice<ResumeAction>({ op: "endNormally" }, 1));
    }

    return out;
  },
  act(w, action) {
    if (action.op === "emitSnapshot" || action.op === "emitEvent") {
      if (action.sequence >= w.state.nextSeq) w.state.nextSeq = action.sequence + 1;
    }

    w.hosts.feed.send(action);
  },
  check(w) {
    const snap = w.snapshots.feed;
    const activeSubs = snap.subscribers.filter((s) => s.status === "active");

    expect(snap.subscribersCount, "subscriber-refcount-matches").toEqual(activeSubs.length);
    checkUpstreamOverlap(snap);

    // A disconnect (typed or interruption) must never terminate the feed for active subscribers.
    if (
      snap.interruptDisconnectFired &&
      activeSubs.length === 0 &&
      snap.activeRuns === 0 &&
      snap.subscribers.some((s) => s.status === "interrupted")
    ) {
      knownBug("resume-interrupt-disconnect-ends-feed", { issue: "ENG-1441" });
    }

    if (activeSubs.length > 0 && !snap.fatalActive) {
      expect(snap.activeRuns, "disconnect-always-resumes").toEqual(1);
    } else if (activeSubs.length === 0) {
      assert(
        snap.activeRuns === 0,
        "no-upstream-when-idle",
        `activeRuns=${snap.activeRuns} openCount=${snap.openCount}`
      );
    }

    for (const sub of snap.subscribers) checkSubscriberItems(sub);
  },
});
