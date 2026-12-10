import { DomainEvent, type SessionId, type Turn } from "@polaris/protocol";
import { Duration, Effect, Predicate, Stream } from "effect";
import { unconfirmedStop, userStop } from "../stopNotice.ts";
import { SUBAGENT_FOREGROUND_LIMIT_MS } from "./limits.ts";
import { EventStore } from "../../store/EventStore.ts";
import { type ReadModel, workingTurn } from "../../store/model.ts";
import { buildReport, type Report, renderReport, REPORT_LIMIT } from "./report.ts";

interface ForegroundChild {
  readonly sessionId: SessionId;
  readonly name: string;
}

const ownerWorking = (model: ReadModel, parent: SessionId, child: SessionId) => {
  const link = model.sessions.get(child)?.session.subagent;

  return (
    link?.parentSessionId === parent &&
    !link.background &&
    model.sessions
      .get(parent)
      ?.turns.some(
        (turn) =>
          turn.id === link.parentTurnId &&
          turn.status === "working" &&
          turn.interruptRequestedAt == null
      ) === true
  );
};

interface ForegroundTarget extends ForegroundChild {
  readonly turnId: Turn["id"] | undefined;
}

const initialTurn = (model: ReadModel, { sessionId, turnId }: ForegroundTarget) =>
  model.sessions
    .get(sessionId)
    ?.turns.find(({ id, index }) => (turnId === undefined ? index === 0 : id === turnId));

const pastInitialTurn = (model: ReadModel, child: SessionId) =>
  (model.sessions.get(child)?.turns[0]?.index ?? 0) > 0;

const finished = (model: ReadModel, turn: Turn | undefined): turn is Turn =>
  turn !== undefined &&
  turn.status !== "working" &&
  (turn.status !== "interrupted" ||
    model.sessions.get(turn.sessionId)?.session.state !== "limited");

const waitForForeground = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  parent: SessionId,
  children: ReadonlyArray<ForegroundTarget>
) {
  const ids = new Set([parent, ...children.map(({ sessionId }) => sessionId)]);

  const complete = (model: ReadModel) =>
    children.every(
      (child) =>
        model.sessions.get(child.sessionId)?.session.subagent?.stopPending === true ||
        !ownerWorking(model, parent, child.sessionId) ||
        finished(model, initialTurn(model, child)) ||
        pastInitialTurn(model, child.sessionId)
    );

  while (true) {
    const done = yield* Effect.scoped(
      Effect.gen(function* () {
        const feed = yield* store.subscribe({
          filter: (item) =>
            Predicate.isTagged(item, "Event") &&
            DomainEvent.matchOrElse(
              item.envelope.event,
              {
                TurnEnded: ({ turn }) => ids.has(turn.sessionId),
                SessionChildStopChanged: ({ sessionId }) => ids.has(sessionId),
                InterruptRequested: ({ sessionId }) => sessionId === parent,
                SessionStateChanged: ({ sessionId }) => ids.has(sessionId),
              },
              () => false
            ),
        });

        const ready = Effect.map(store.model, complete);

        if (yield* ready) return true;
        yield* feed.pipe(
          Stream.takeUntilEffect(() => ready),
          Stream.runDrain
        );

        return yield* ready;
      })
    );

    if (done) return;
  }
});

const takeReport = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  parent: SessionId,
  target: ForegroundTarget
) {
  const snapshot = yield* store.model;
  const child = target.sessionId;

  if (
    snapshot.sessions.get(child)?.session.subagent?.stopPending ||
    !ownerWorking(snapshot, parent, child)
  )
    return null;

  const turn =
    initialTurn(snapshot, target) ??
    (target.turnId === undefined
      ? undefined
      : ((yield* store.readTurn({ sessionId: child, turnId: target.turnId })) ?? undefined));

  if (!finished(snapshot, turn)) return null;

  const items =
    (yield* store.readTurnItems({ turnIds: [turn.id], upTo: snapshot.sequence })).get(turn.id) ??
    [];

  let report: Report | null = null;

  yield* store.commit({
    commandId: null,
    decide: (model, protect) =>
      Effect.gen(function* () {
        const session = model.sessions.get(child)?.session;

        const latest =
          initialTurn(model, target) ?? (pastInitialTurn(model, child) ? turn : undefined);

        if (
          session !== undefined &&
          !session.subagent?.stopPending &&
          ownerWorking(model, parent, child) &&
          finished(model, latest) &&
          latest.endedAt === turn.endedAt
        ) {
          const allowed = protect !== undefined && (yield* protect(child, parent));
          report = buildReport(session, latest, items, allowed);
        }

        return [];
      }),
  });

  return report;
});

const resultText = (
  reports: ReadonlyArray<Report>,
  waiting: ReadonlyArray<string>,
  unconfirmed: ReadonlyArray<string>,
  timedOut: boolean,
  textLimit: number
) => {
  const title =
    waiting.length === 0
      ? `Finished: ${reports.map(({ name }) => name).join(", ")}.`
      : `${timedOut ? "Still running after 45 minutes" : "Handed off to background delivery"}: ${waiting.join(", ")}.`;

  const footer = [
    ...(unconfirmed.length > 0 ? [unconfirmedStop(unconfirmed.join(", ")), userStop] : []),
    ...(waiting.length > 0 ? ["The remaining reports will arrive after this Turn ends."] : []),
  ].join(" ");

  const room = Math.floor(
    (textLimit - title.length - footer.length - 2 * (reports.length + 1)) /
      Math.max(1, reports.length)
  );

  return [title, ...reports.map((report) => renderReport(report, room)), footer]
    .filter(Boolean)
    .join("\n\n");
};

/** Called once the foreground starts are committed and the spawn lock has been released. */
export const awaitForegroundReports = Effect.fn("Subagents.awaitForegroundReports")(function* (
  parent: SessionId,
  children: ReadonlyArray<ForegroundChild>,
  limitMs: number = SUBAGENT_FOREGROUND_LIMIT_MS,
  responseOverhead = 0
) {
  const store = yield* EventStore;
  const owner = (yield* store.model).sessions.get(parent);
  const parentTurn = owner === undefined ? undefined : workingTurn(owner);
  const turnIds = yield* store.readTurnIds(children.map(({ sessionId }) => sessionId));

  const targets = children.map((child) => ({
    ...child,
    turnId: turnIds.get(child.sessionId)?.[0],
  }));

  const wait = yield* waitForForeground(store, parent, targets).pipe(
    Effect.timeoutOption(Duration.millis(limitMs))
  );

  const entries = yield* Effect.forEach(targets, (target) => takeReport(store, parent, target));
  const model = yield* store.model;
  const pending: string[] = [];
  const waiting: string[] = [];
  const reports: Report[] = [];

  for (const [i, { name, sessionId }] of targets.entries()) {
    const report = entries[i];

    if (model.sessions.get(sessionId)?.session.subagent?.stopPending === true) pending.push(name);
    else if (report != null) {
      reports.push(report);
      continue;
    }

    waiting.push(name);
  }

  const text = resultText(
    reports,
    waiting,
    pending,
    Predicate.isTagged(wait, "None"),
    REPORT_LIMIT - responseOverhead
  );

  if (parentTurn !== undefined && reports.length > 0)
    yield* store.subagentReports.reserveForeground(
      parent,
      parentTurn.id,
      reports.map(({ turn }) => turn),
      text
    );

  return text;
});
