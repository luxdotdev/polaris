import { AgentSession, CommandId, DomainEvent, SessionId, WorkspaceId } from "@polaris/protocol";
import type { HostScheduler, Schedule, SchedulerSettle } from "@anomaly/tear/host";
import { StepScheduler } from "@anomaly/tear/host/schedule";
import { assert, choice, expect, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Predicate,
  Scheduler,
  Schema,
  Scope,
} from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { NOTIFY_INTERVAL_MS, notifier, type Notifier } from "./notify.ts";

const EPOCH_MS = 1_767_225_600_000;

const SESSIONS = ["s1", "s2"] as const;

const IDS = ["n1", "n2", "n3"] as const;

const WS = WorkspaceId.make("ws-notify-tear");

const commandIdFor = (session: SessionKey, id: IdKey) => CommandId.make(`${session}:${id}`);

const CREATED_AT = "2026-01-01T00:00:00.000Z";

type SessionKey = (typeof SESSIONS)[number];

type IdKey = (typeof IDS)[number];

type Act =
  | { readonly op: "notify"; readonly session: SessionKey; readonly id: IdKey }
  | { readonly op: "advance"; readonly ms: number };

const ReplySchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("advance"),
    nowMs: Schema.Number,
  }),
  Schema.Struct({
    op: Schema.Literal("notify"),
    session: Schema.Literals(SESSIONS),
    id: Schema.Literals(IDS),
    tag: Schema.String,
    retryInSeconds: Schema.NullOr(Schema.Number),
    nowMs: Schema.Number,
  }),
]);

type Reply = Schema.Schema.Type<typeof ReplySchema>;

const decodeReply = Schema.decodeUnknownSync(ReplySchema);

interface RecordedEvent {
  readonly id: string;
  readonly sessionId: string;
  readonly atMs: number;
  readonly automatic: boolean;
}

interface Snap {
  readonly nowMs: number;
  readonly events: ReadonlyArray<RecordedEvent>;
}

const flushMicrotasks = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
};

class EffectStepScheduler implements HostScheduler {
  readonly steps = new StepScheduler();
  private now = EPOCH_MS;
  private nextDispatcherId = 1;
  private readonly queues = new Map<number, Array<() => void>>();
  private readonly sleeps: Array<{ due: number; wake: () => void }> = [];
  private running: Array<{ done: boolean }> = [];
  readonly context: Context.Context<never>;
  readonly layer: Layer.Layer<never>;

  constructor(private readonly maxOps = 4) {
    const capOps = Math.max(3, maxOps);

    const scheduler: Scheduler.Scheduler = {
      executionMode: "async",
      shouldYield: (fiber) => fiber.currentOpCount >= capOps,
      makeDispatcher: () => {
        const id = this.nextDispatcherId++;
        const queue: Array<() => void> = [];
        this.queues.set(id, queue);

        return {
          scheduleTask: (task) => {
            queue.push(task);
          },
          flush: () => {
            while (queue.length > 0) queue.shift()?.();
          },
        };
      },
    };

    const clock: Clock.Clock = {
      currentTimeMillisUnsafe: () => this.now,
      currentTimeMillis: Effect.sync(() => this.now),
      currentTimeNanosUnsafe: () => BigInt(this.now) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(this.now) * 1_000_000n),
      monotonicTimeNanosUnsafe: () => BigInt(this.now - EPOCH_MS) * 1_000_000n,
      monotonicTimeNanos: Effect.sync(() => BigInt(this.now - EPOCH_MS) * 1_000_000n),
      sleep: (duration) =>
        Effect.callback<void>((resume) => {
          const ms = Math.max(0, Math.ceil(Duration.toMillis(duration)));
          const entry = { due: this.now + ms, wake: () => resume(Effect.void) };
          this.sleeps.push(entry);

          return Effect.sync(() => {
            const idx = this.sleeps.indexOf(entry);

            if (idx >= 0) this.sleeps.splice(idx, 1);
          });
        }),
    };

    this.context = Context.make(Scheduler.Scheduler, scheduler).pipe(
      Context.add(Scheduler.MaxOpsBeforeYield, capOps),
      Context.add(Clock.Clock, clock)
    );
    this.layer = Layer.succeedContext(this.context);
  }

  nowMs() {
    return this.now;
  }

  advanceMs(ms: number) {
    this.now += ms;
    const due = this.sleeps.filter((s) => s.due <= this.now);

    for (const entry of due) {
      const idx = this.sleeps.indexOf(entry);

      if (idx >= 0) this.sleeps.splice(idx, 1);
      entry.wake();
    }
  }

  begin(schedule: Schedule | undefined, continuation = false) {
    this.steps.begin(schedule, continuation);
    this.running = [];
  }

  log() {
    return this.steps.log();
  }

  teardown() {
    this.queues.clear();
    this.sleeps.length = 0;
    this.running = [];
  }

  private runnableIds(): Array<{ id: string }> {
    const ready: Array<{ id: string }> = [];

    for (const [id, q] of this.queues) if (q.length > 0) ready.push({ id: String(id) });

    return ready;
  }

  private async pump(until: () => boolean, maxQuanta = 20_000) {
    for (let q = 0; q < maxQuanta; q++) {
      if (until()) return true;
      const ready = this.runnableIds();

      if (ready.length > 0) {
        const chosen = this.steps.pick(ready);
        const task = this.queues.get(Number(chosen.id))?.shift();
        task?.();
        continue;
      }

      await flushMicrotasks();

      if (this.runnableIds().length === 0) return until();
    }

    return until();
  }

  async run<A, E>(effect: Effect.Effect<A, E, never>): Promise<A> {
    const entry = { done: false };
    const fiber = Effect.runForkWith(this.context)(Effect.yieldNow.pipe(Effect.andThen(effect)));

    const result = new Promise<A>((resolve, reject) => {
      fiber.addObserver((exit) => {
        entry.done = true;

        if (Exit.isSuccess(exit)) resolve(exit.value);
        else reject(exit.cause);
      });
    });

    this.running.push(entry);

    if (this.running.length >= this.steps.expectedCalls()) {
      const batch = this.running;
      this.running = [];
      const ok = await this.pump(() => batch.every((e) => e.done));

      if (!ok) throw new Error("EffectStepScheduler: effect stalled before settling");
    }

    return result;
  }

  async settle(): Promise<SchedulerSettle> {
    await this.pump(() => false);

    return { settled: true, reason: "idle", pendingIo: [], nextTimerNs: null };
  }
}

const seedSession = (id: SessionId) =>
  DomainEvent.cases.SessionCreated.make({
    session: AgentSession.make({
      id,
      workspaceId: WS,
      harness: "codex",
      title: `Session ${id}`,
      cwd: "/tmp/notify-tear",
      worktreeId: null,
      state: "idle",
      permissionMode: "supervised",
      model: null,
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    }),
  });

interface App {
  readonly scheduler: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly store: EventStore["Service"];
  readonly notifications: Notifier;
}

const daemon = host<App, Act, Reply, Snap>({
  async open() {
    const scheduler = new EffectStepScheduler(4);
    const scope = Scope.makeUnsafe();

    const built = await scheduler.run(
      Layer.buildWithScope(
        EventStore.layerSqlite(":memory:").pipe(Layer.provideMerge(scheduler.layer)),
        scope
      )
    );

    const store = Context.get(built, EventStore);
    await scheduler.run(
      store.commit({
        commandId: null,
        decide: () => Effect.succeed(SESSIONS.map((s) => seedSession(SessionId.make(s)))),
      })
    );
    const notifications = notifier(store, () => scheduler.nowMs());

    return { scheduler, scope, store, notifications };
  },
  scheduler: (app) => app.scheduler,
  async act(app, action) {
    if (action.op === "advance") {
      await app.scheduler.run(Effect.sync(() => app.scheduler.advanceMs(action.ms)));

      return { op: "advance", nowMs: app.scheduler.nowMs() };
    }

    const commandId = commandIdFor(action.session, action.id);

    const outcome = await app.scheduler.run(
      app.notifications.notify(
        SessionId.make(action.session),
        { title: "Update", body: `Notice ${commandId}` },
        commandId
      )
    );

    return {
      op: "notify",
      session: action.session,
      id: action.id,
      tag: outcome._tag,
      retryInSeconds: Predicate.isTagged(outcome, "RateLimited") ? outcome.retryInSeconds : null,
      nowMs: app.scheduler.nowMs(),
    };
  },
  async observe(app) {
    const events = await app.scheduler.run(
      Effect.gen(function* () {
        const model = yield* app.store.model;

        const rows = yield* app.store.readEvents({
          after: 0,
          upTo: model.sequence,
          sessionId: null,
          eventTypes: ["SessionNotified"],
        });

        return rows.flatMap((row) =>
          Predicate.isTagged(row.event, "SessionNotified")
            ? [
                {
                  id: row.event.notification.id,
                  sessionId: row.event.sessionId,
                  atMs: Date.parse(row.event.notification.at),
                  automatic: row.event.notification.automatic,
                },
              ]
            : []
        );
      })
    );

    return { nowMs: app.scheduler.nowMs(), events };
  },
  async close(app) {
    await app.scheduler.run(Scope.close(app.scope, Exit.void));
  },
});

interface StepReply {
  readonly step: number;
  readonly id: IdKey;
  readonly session: SessionKey;
  readonly tag: string;
  readonly nowMs: number;
}

interface State {
  sentIds: Array<string>;
  stepReplies: Array<StepReply>;
  lastStep: number;
}

const collectEventsById = (events: ReadonlyArray<RecordedEvent>) => {
  const eventById = new Map<string, RecordedEvent>();
  const lastBySession = new Map<string, number>();

  for (const ev of events) {
    assert(!eventById.has(ev.id), "unique-notification-id", `duplicate notification ${ev.id}`);
    eventById.set(ev.id, ev);

    if (ev.automatic) continue;
    const prev = lastBySession.get(ev.sessionId);

    if (prev !== undefined) {
      assert(
        ev.atMs - prev >= NOTIFY_INTERVAL_MS,
        "at-most-one-notified-per-interval",
        `session ${ev.sessionId} notified ${ev.atMs - prev}ms after previous`
      );
    }

    lastBySession.set(ev.sessionId, ev.atMs);
  }

  return eventById;
};

const checkStepReply = (
  reply: StepReply,
  ev: RecordedEvent,
  priorSentIds: ReadonlyArray<string>,
  stepReplies: ReadonlyArray<StepReply>
) => {
  const key = commandIdFor(reply.session, reply.id);

  const concurrentSameIdSent =
    reply.tag === "RateLimited" &&
    !priorSentIds.includes(key) &&
    reply.nowMs === ev.atMs &&
    stepReplies.some(
      (other) => other.session === reply.session && other.id === reply.id && other.tag === "Sent"
    );

  if (concurrentSameIdSent)
    knownBug("notify-concurrent-same-id-rate-limited", { issue: "ENG-1441" });

  assert(
    reply.tag === "Sent" || reply.tag === "AlreadySent",
    "same-id-sent-or-already-sent",
    `concurrent notify for committed id ${key} returned ${reply.tag}`
  );
};

export default test<Act, State, { daemon: typeof daemon }>({
  id: "mcp-notify",
  maxSteps: 18,
  concurrency: 2,
  hosts: { daemon },
  state: () => ({ sentIds: [], stepReplies: [], lastStep: 0 }),
  choices(): Choice<Act>[] {
    const items: Choice<Act>[] = [
      choice<Act>({ op: "advance", ms: 15_000 }, 2),
      choice<Act>({ op: "advance", ms: NOTIFY_INTERVAL_MS }, 2),
    ];

    for (const session of SESSIONS)
      for (const id of IDS) items.push(choice<Act>({ op: "notify", session, id }, 3));

    return items;
  },
  act(w, action) {
    if (w.state.lastStep !== w.step) {
      for (const prev of w.state.stepReplies) {
        const key = commandIdFor(prev.session, prev.id);

        if (prev.tag === "Sent" && !w.state.sentIds.includes(key)) w.state.sentIds.push(key);
      }

      w.state.stepReplies = [];
      w.state.lastStep = w.step;
    }

    w.hosts.daemon.send(action);
  },
  reply(w, sent, rawReply) {
    const reply = decodeReply(rawReply);

    if (reply.op !== "notify") return;

    const key = commandIdFor(reply.session, reply.id);

    if (w.state.sentIds.includes(key)) {
      expect(reply.tag, "retry-returns-already-sent").toEqual("AlreadySent");
    }

    w.state.stepReplies.push({
      step: sent.step,
      id: reply.id,
      session: reply.session,
      tag: reply.tag,
      nowMs: reply.nowMs,
    });
  },
  check(w) {
    const eventById = collectEventsById(w.snapshots.daemon.events);
    const sentCountById = new Map<string, number>();

    for (const r of w.state.stepReplies) {
      const key = commandIdFor(r.session, r.id);

      if (r.tag === "Sent") sentCountById.set(key, (sentCountById.get(key) ?? 0) + 1);
      const ev = eventById.get(key);

      if (ev !== undefined && r.nowMs >= ev.atMs)
        checkStepReply(r, ev, w.state.sentIds, w.state.stepReplies);
    }

    for (const [id, count] of sentCountById) {
      assert(count === 1, "at-most-one-sent-per-id", `id ${id} returned Sent ${count} times`);
      assert(eventById.has(id), "sent-recorded-in-store", `sent id ${id} missing from store`);
    }
  },
});
