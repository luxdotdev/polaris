import { AgentSession, CommandId, DomainEvent, SessionId, WorkspaceId } from "@polaris/protocol";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Context, Effect, Exit, Layer, Predicate, Schema, Scope } from "effect";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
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
    const scheduler = new EffectStepScheduler({ epochMs: EPOCH_MS });
    const scope = Scope.makeUnsafe();

    const built = await scheduler.runNow(
      Layer.buildWithScope(
        EventStore.layerSqlite(":memory:").pipe(Layer.provideMerge(scheduler.layer)),
        scope
      )
    );

    const store = Context.get(built, EventStore);
    await scheduler.runNow(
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
    await app.scheduler.runNow(Scope.close(app.scope, Exit.void));
  },
});

type NotifyReply = Extract<Reply, { op: "notify" }>;

/** The model at the start of a step: the clock, each session's last Sent time and every Sent id. */
interface State {
  nowMs: number;
  lastSent: Partial<Record<SessionKey, number>>;
  sentIds: Array<string>;
  lastStep: number;
  stepAdvanceMs: number;
  stepReplies: Array<NotifyReply>;
}

/** What the checks read of the model; `check` sees the state read-only. */
interface ModelView {
  readonly nowMs: number;
  readonly lastSent: Readonly<Partial<Record<SessionKey, number>>>;
  readonly sentIds: ReadonlyArray<string>;
  readonly stepAdvanceMs: number;
}

const retryAfter = (at: number, last: number) =>
  Math.ceil((NOTIFY_INTERVAL_MS - (at - last)) / 1000);

/** The times a notify in this step may have read: the step's start, or after a concurrent advance. */
const candidateTimes = (state: ModelView) =>
  state.stepAdvanceMs === 0 ? [state.nowMs] : [state.nowMs, state.nowMs + state.stepAdvanceMs];

const foldStep = (state: State, events: ReadonlyArray<RecordedEvent>) => {
  state.nowMs += state.stepAdvanceMs;

  for (const ev of events) {
    if (ev.automatic) continue;

    if (!state.sentIds.includes(ev.id)) state.sentIds.push(ev.id);
    // SAFETY: the host only creates the sessions in SESSIONS.
    const session = ev.sessionId as SessionKey;
    state.lastSent[session] = Math.max(state.lastSent[session] ?? ev.atMs, ev.atMs);
  }

  state.stepAdvanceMs = 0;
  state.stepReplies = [];
};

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

/** A reply against the model at the step's start; same-step races are checked at quiet. */
const checkReplyAgainstModel = (state: ModelView, reply: NotifyReply) => {
  const key = commandIdFor(reply.session, reply.id);

  if (state.sentIds.includes(key)) {
    expect(reply.tag, "retry-returns-already-sent").toEqual("AlreadySent");

    return;
  }

  const last = state.lastSent[reply.session];
  const times = candidateTimes(state);
  const limitedAt = times.filter((at) => last !== undefined && at - last < NOTIFY_INTERVAL_MS);

  if (last === undefined || limitedAt.length < times.length) return;
  expect(reply.tag, "within-interval-rate-limited").toEqual("RateLimited");
  const retries = limitedAt.map((at) => retryAfter(at, last));

  assert(
    reply.retryInSeconds !== null && retries.includes(reply.retryInSeconds),
    "retry-in-seconds-counts-down",
    `retryInSeconds ${reply.retryInSeconds}, expected one of ${JSON.stringify(retries)}`
  );
};

/** A session free at the step's start sends exactly one of its notifies; the rest see that one. */
const checkFreeSession = (
  state: ModelView,
  session: SessionKey,
  replies: ReadonlyArray<NotifyReply>,
  eventById: ReadonlyMap<string, RecordedEvent>
) => {
  const fresh = replies.filter((r) => !state.sentIds.includes(commandIdFor(session, r.id)));
  const last = state.lastSent[session];

  const free = candidateTimes(state).every(
    (at) => last === undefined || at - last >= NOTIFY_INTERVAL_MS
  );

  if (!free || fresh.length === 0) return;
  const sent = fresh.filter((r) => r.tag === "Sent");

  assert(
    sent.length === 1,
    "free-session-sends-one",
    `session ${session} sent ${sent.length} of ${JSON.stringify(fresh.map((r) => r.tag))}`
  );
  const first = sent[0];

  if (first === undefined) return;
  const at = eventById.get(commandIdFor(session, first.id))?.atMs ?? state.nowMs;

  for (const other of fresh) {
    if (other === first) continue;

    if (other.id === first.id) {
      expect(other.tag, "concurrent-retry-already-sent").toEqual("AlreadySent");
      continue;
    }

    expect(other.tag, "concurrent-other-rate-limited").toEqual("RateLimited");

    const retries = candidateTimes(state)
      .filter((t) => t >= at)
      .map((t) => retryAfter(t, at));

    assert(
      other.retryInSeconds !== null && retries.includes(other.retryInSeconds),
      "concurrent-retry-in-seconds",
      `retryInSeconds ${other.retryInSeconds}, expected one of ${JSON.stringify(retries)}`
    );
  }
};

export default test<Act, State, { daemon: typeof daemon }>({
  id: "mcp-notify",
  maxSteps: 18,
  concurrency: 2,
  hosts: { daemon },
  state: () => ({
    nowMs: EPOCH_MS,
    lastSent: {},
    sentIds: [],
    lastStep: 0,
    stepAdvanceMs: 0,
    stepReplies: [],
  }),
  choices(): Choice<Act>[] {
    const items: Choice<Act>[] = [
      choice<Act>({ op: "advance", ms: 15_000 }, 2),
      choice<Act>({ op: "advance", ms: NOTIFY_INTERVAL_MS - 1 }, 2),
      choice<Act>({ op: "advance", ms: 1 }, 2),
      choice<Act>({ op: "advance", ms: NOTIFY_INTERVAL_MS }, 2),
    ];

    for (const session of SESSIONS)
      for (const id of IDS) items.push(choice<Act>({ op: "notify", session, id }, 3));

    return items;
  },
  act(w, action) {
    if (w.state.lastStep !== w.step) {
      foldStep(w.state, w.snapshots.daemon.events);
      w.state.lastStep = w.step;
    }

    if (action.op === "advance") w.state.stepAdvanceMs += action.ms;
    w.hosts.daemon.send(action);
  },
  reply(w, _sent, rawReply) {
    const reply = decodeReply(rawReply);

    if (reply.op !== "notify") return;
    checkReplyAgainstModel(w.state, reply);
    w.state.stepReplies.push(reply);
  },
  check(w) {
    const eventById = collectEventsById(w.snapshots.daemon.events);
    const sentCountById = new Map<string, number>();

    for (const r of w.state.stepReplies) {
      const key = commandIdFor(r.session, r.id);

      if (r.tag === "Sent") sentCountById.set(key, (sentCountById.get(key) ?? 0) + 1);
    }

    for (const [id, count] of sentCountById) {
      assert(count === 1, "at-most-one-sent-per-id", `id ${id} returned Sent ${count} times`);
      assert(eventById.has(id), "sent-recorded-in-store", `sent id ${id} missing from store`);
      assert(!w.state.sentIds.includes(id), "sent-only-once-ever", `id ${id} was Sent before`);
    }

    for (const ev of eventById.values()) {
      const known = w.state.sentIds.includes(ev.id) || sentCountById.has(ev.id);

      assert(
        known,
        "recorded-only-when-sent",
        `notification ${ev.id} recorded without a Sent reply`
      );
    }

    for (const session of SESSIONS) {
      const replies = w.state.stepReplies.filter((r) => r.session === session);

      checkFreeSession(w.state, session, replies, eventById);
    }
  },
});
