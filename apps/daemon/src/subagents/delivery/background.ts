import { Actor, DomainEvent, type SessionId, type Turn, TurnTrigger } from "@polaris/protocol";
import { Clock, Effect, Predicate, type Scope, Stream } from "effect";
import { newTurn, startedTurn } from "../../constellation/delivery/turns.ts";
import {
  mirroredGraphs,
  nextMirrorChange,
  pausedInputRefusal,
} from "../../engine/sessionBoundary.ts";
import { decideSession } from "../../engine/session.ts";
import { takesTurn } from "../../engine/session.turns.ts";
import { withWorkerAdmission } from "../../resources/workerAdmission.ts";
import { graphEvent } from "../../store/constellation.ts";
import type { EventStore } from "../../store/EventStore.ts";
import type { ReadModel, SessionRecord } from "../../store/model.ts";
import { queueOf } from "../../store/queuedTurns.ts";
import { buildReport, type Report, renderReport, PRIVATE_REPORT_WITHHELD } from "./report.ts";

const BATCH_LIMIT = 32_000;

const ready = (record: SessionRecord | undefined): record is SessionRecord =>
  record !== undefined &&
  (record.session.state === "idle" || record.session.state === "dormant") &&
  record.pending.size === 0 &&
  queueOf(record).length === 0 &&
  takesTurn(record);

const reportable = (model: ReadModel, parentId: SessionId, turn: Turn) => {
  const child = model.sessions.get(turn.sessionId);
  const live = child?.turns.find(({ id }) => id === turn.id);

  return child?.session.subagent?.parentSessionId === parentId &&
    (live === undefined || (live.status === turn.status && live.endedAt === turn.endedAt)) &&
    (turn.status !== "interrupted" || child.session.state !== "limited")
    ? child.session
    : undefined;
};

const capture = Effect.fnUntraced(function* (store: EventStore["Service"], parentId: SessionId) {
  const model = yield* store.model;
  const candidates = yield* store.subagentReports.pending(parentId);

  const eligible = candidates.filter(
    ({ turn, sequence }) =>
      sequence <= model.sequence && reportable(model, parentId, turn) !== undefined
  );

  const items = yield* store.readTurnItems({
    turnIds: eligible.map(({ turn }) => turn.id),
    upTo: model.sequence,
  });

  return { pending: candidates.length > 0, turns: eligible.map(({ turn }) => turn), items };
});

type Capture = Effect.Success<ReturnType<typeof capture>>;

const renderBatch = (model: ReadModel, parentId: SessionId, { turns, items }: Capture) => {
  const reports: Array<Report> = [];
  let size = 0;

  for (const turn of turns) {
    const child = reportable(model, parentId, turn);

    if (child === undefined) continue;
    const report = buildReport(child, turn, items.get(turn.id) ?? [], true);

    if (report === null) continue;
    const length = Math.max(renderReport(report).length, PRIVATE_REPORT_WITHHELD.length);

    if (reports.length > 0 && size + 2 + length > BATCH_LIMIT) break;
    size += length + (reports.length > 0 ? 2 : 0);
    reports.push(report);
  }

  return reports;
};

const commitBatch = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  parentId: SessionId,
  snapshot: Capture,
  onHeld: Effect.Effect<void>
) {
  const at = new Date(yield* Clock.currentTimeMillis).toISOString();
  let held = false;

  const commit = yield* store.commit({
    commandId: null,
    decide: (model, protect) =>
      Effect.gen(function* () {
        const parent = model.sessions.get(parentId);

        if (!ready(parent)) return [];
        const [first, ...rest] = renderBatch(model, parentId, snapshot);

        if (first === undefined) return [];
        const actor = Actor.cases.AgentSession.make({ sessionId: first.turn.sessionId });

        // An agent's report is not the owner's input: it stays pending until the pause ends.
        const mirrors = yield* mirroredGraphs(store, parentId);
        held = pausedInputRefusal(model, parentId, { actor }, mirrors) !== null;

        if (held) return [];

        const reference = ({ name, turn }: Report) => ({
          name,
          sessionId: turn.sessionId,
          turnId: turn.id,
        });

        const trigger = TurnTrigger.cases.SubagentsReported.make({
          reports: [reference(first), ...rest.map(reference)],
        });

        const text = yield* Effect.forEach([first, ...rest], (report) =>
          (protect?.(report.turn.sessionId, parentId) ?? Effect.succeed(false)).pipe(
            Effect.map((allowed) => (allowed ? renderReport(report) : PRIVATE_REPORT_WITHHELD))
          )
        );

        const turn = newTurn(parent.session, text.join("\n\n"), at, undefined, trigger);

        const decision = decideSession(parent, { type: "turn.send", turn });

        return decision.rejection === null && startedTurn(decision.events) !== undefined
          ? decision.events
          : [];
      }),
  });

  if (held) yield* onHeld;

  return Predicate.isTagged(commit, "Committed")
    ? startedTurn(commit.envelopes.map(({ event }) => event))
    : undefined;
});

interface Wake {
  again: boolean;
}

/** Follows only lifecycle edges; the durable outbox also covers restarts and a dropped subscription. */
export const followSubagentReports = (
  store: EventStore["Service"],
  scope: Scope.Scope,
  runTurn: (turn: Turn) => Effect.Effect<void>
) => {
  const running = new Map<SessionId, Wake>();
  const waiting = new Set<SessionId>();
  const mirrored = new Set<SessionId>();

  /** Retries a pending report once the owner Host's mirror changes, as a Resume there does. */
  const followMirror = Effect.fnUntraced(function* (
    sessionId: SessionId,
    changed: Effect.Effect<void>
  ) {
    if (mirrored.has(sessionId)) return;
    mirrored.add(sessionId);
    yield* changed.pipe(
      Effect.ensuring(Effect.sync(() => mirrored.delete(sessionId))),
      Effect.andThen(Effect.suspend(() => refresh(sessionId))),
      Effect.forkIn(scope)
    );
  });

  const notify = Effect.fnUntraced(function* (sessionId: SessionId): Effect.fn.Return<void> {
    const active = running.get(sessionId);

    if (active !== undefined) {
      active.again = true;

      return;
    }

    const wake = { again: true };
    running.set(sessionId, wake);

    yield* Effect.gen(function* () {
      while (wake.again) {
        wake.again = false;
        const parent = (yield* store.model).sessions.get(sessionId);

        if (parent === undefined || parent.session.state === "archived") waiting.delete(sessionId);

        if (!ready(parent)) continue;
        const snapshot = yield* capture(store, sessionId);

        if (!snapshot.pending) waiting.delete(sessionId);

        if (snapshot.turns.length === 0) continue;
        const changed = yield* nextMirrorChange(store, sessionId);
        const onHeld = changed === null ? Effect.void : followMirror(sessionId, changed);
        yield* withWorkerAdmission(
          store,
          sessionId,
          Effect.flatMap(commitBatch(store, sessionId, snapshot, onHeld), (turn) =>
            turn === undefined ? Effect.void : runTurn(turn)
          )
        );
      }
    }).pipe(
      Effect.catch((error) => Effect.logWarning("Subagent report delivery failed", error)),
      Effect.ensuring(Effect.sync(() => running.delete(sessionId))),
      Effect.forkIn(scope)
    );
  });

  const schedule = (id: SessionId) =>
    Effect.sync(() => waiting.add(id)).pipe(Effect.andThen(notify(id)));

  const refresh = (id: SessionId) => (waiting.has(id) ? notify(id) : Effect.void);

  const onEnd = Effect.fnUntraced(function* (id: SessionId) {
    const child = (yield* store.model).sessions.get(id)?.session.subagent;

    if (child !== undefined) yield* schedule(child.parentSessionId);
    yield* refresh(id);
  });

  const follow = Effect.scoped(
    Effect.gen(function* () {
      const feed = yield* store.subscribe({
        filter: (item) =>
          Predicate.isTagged(item, "Event") &&
          (DomainEvent.guards.TurnEnded(item.envelope.event) ||
            DomainEvent.guards.SessionStateChanged(item.envelope.event) ||
            DomainEvent.guards.QueuedTurnCancelled(item.envelope.event) ||
            graphEvent(item.envelope.event) !== null),
      });

      yield* Effect.forEach(yield* store.subagentReports.parents, schedule, { discard: true });
      yield* Stream.runForEach(feed, (item) =>
        Predicate.isTagged(item, "Event")
          ? DomainEvent.matchOrElse(
              item.envelope.event,
              {
                TurnEnded: ({ turn }) => onEnd(turn.sessionId),
                SessionStateChanged: ({ sessionId }) => refresh(sessionId),
                QueuedTurnCancelled: ({ sessionId }) => refresh(sessionId),
              },
              // A Constellation that resumed or settled an Attempt may take its workers' reports.
              () => Effect.forEach([...waiting], refresh, { discard: true })
            )
          : Effect.void
      );
    })
  );

  return follow.pipe(
    Effect.catch((error) =>
      Effect.logWarning("Subagent report observer failed", error).pipe(Effect.delay("1 second"))
    ),
    Effect.forever,
    Effect.forkIn(scope),
    Effect.asVoid
  );
};
