import {
  type CommandId,
  CommandRejected,
  DomainEvent,
  type SessionId,
  type Turn,
} from "@polaris/protocol";
import { Duration, Effect, Predicate, Stream } from "effect";
import { SUBAGENT_FOREGROUND_LIMIT_MS } from "./limits.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { foregroundReportReceipt } from "../../store/subagentReports.ts";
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

  if (!ownerWorking(snapshot, parent, child)) return null;

  const turn =
    initialTurn(snapshot, target) ??
    (target.turnId === undefined
      ? undefined
      : ((yield* store.readTurn({ sessionId: child, turnId: target.turnId })) ?? undefined));

  if (!finished(snapshot, turn)) return null;

  const items =
    (yield* store.readTurnItems({ turnIds: [turn.id], upTo: snapshot.sequence })).get(turn.id) ??
    [];

  const commandId = foregroundReportReceipt(turn.id);
  let report: Report | null = null;

  // The call owns results only while its original parent Turn can still receive the tool result.
  const take = (receipt: CommandId | null) =>
    store
      .commit({
        commandId: receipt,
        internalReceipt: receipt === null ? undefined : "subagent-foreground",
        recordRejection: false,
        decide: (model, protect) =>
          Effect.gen(function* () {
            const session = model.sessions.get(child)?.session;

            const latest =
              initialTurn(model, target) ?? (pastInitialTurn(model, child) ? turn : undefined);

            if (
              session === undefined ||
              !ownerWorking(model, parent, child) ||
              !finished(model, latest) ||
              latest.endedAt !== turn.endedAt
            )
              return yield* new CommandRejected({
                commandId,
                reason: "The report handed off to background delivery",
              });
            const allowed = protect !== undefined && (yield* protect(child, parent));
            report = buildReport(session, latest, items, allowed);

            return [];
          }),
      })
      .pipe(Effect.catchTag("CommandRejected", () => Effect.succeed(null)));

  const first = yield* take(commandId);
  // Retry a lost tool response under the same privacy check, without another delivery receipt.

  const committed =
    first !== null && Predicate.isTagged(first, "Duplicate") ? yield* take(null) : first;

  return committed !== null && Predicate.isTagged(committed, "Committed") ? report : null;
});

const resultText = (
  reports: ReadonlyArray<Report>,
  waiting: ReadonlyArray<string>,
  timedOut: boolean,
  textLimit: number
) => {
  const title =
    waiting.length === 0
      ? `Finished: ${reports.map(({ name }) => name).join(", ")}.`
      : `${timedOut ? "Still running after 45 minutes" : "Handed off to background delivery"}: ${waiting.join(", ")}.`;

  const footer =
    waiting.length === 0 ? "" : "The remaining reports will arrive after this Turn ends.";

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
  const turnIds = yield* store.readTurnIds(children.map(({ sessionId }) => sessionId));

  const targets = children.map((child) => ({
    ...child,
    turnId: turnIds.get(child.sessionId)?.[0],
  }));

  const wait = yield* waitForForeground(store, parent, targets).pipe(
    Effect.timeoutOption(Duration.millis(limitMs))
  );

  const entries = yield* Effect.forEach(targets, (target) => takeReport(store, parent, target));

  const reports = entries.flatMap((report) => (report === null ? [] : [report]));
  const waiting = children.flatMap(({ name }, i) => (entries[i] === null ? [name] : []));

  return resultText(
    reports,
    waiting,
    Predicate.isTagged(wait, "None"),
    REPORT_LIMIT - responseOverhead
  );
});
