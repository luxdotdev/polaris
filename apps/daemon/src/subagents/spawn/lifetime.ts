import { DomainEvent, type SessionId, type SubagentId, type TurnId } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { LiveItem } from "../../store/EventStore.ts";
import { workingTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { DEFAULT_INTERRUPT_GRACE, type EngineRuntime } from "../../engine/runtime.ts";
import { decideSession } from "../../engine/session.ts";
import { clearQueue } from "../../engine/session.queue.ts";
import { waitingOnBackgroundWork } from "../../engine/session.backgroundTasks.ts";
import type { HarnessSession } from "../../harness/HarnessDriver.ts";

export const parentArchived = (model: ReadModel, record: SessionRecord | undefined) => {
  const link = record?.session.subagent;

  return (
    link !== undefined && model.sessions.get(link.parentSessionId)?.session.state === "archived"
  );
};

/** Committed with the parent archive so a completing child can't run its queued Turns. */
export const endChildWork = (model: ReadModel, parent: SessionId, at: string) =>
  childrenOf(model, parent).flatMap((record) => {
    const stop = decideSession(record, { type: "turn.interrupt", at, force: false });

    return [...stop.events, ...clearQueue(record, "The parent session was archived")];
  });

export const childrenOf = (model: ReadModel, parent: SessionId) =>
  [...model.sessions.values()].filter(
    (record) => record.session.subagent?.parentSessionId === parent
  );

const newIds = <Id>(ids: ReadonlyArray<Id>, requested: Set<Id>) =>
  ids.filter((id) => {
    if (requested.has(id)) return false;
    requested.add(id);

    return true;
  });

const nativeStops = (sessionId: SessionId, harness: HarnessSession) => {
  const commands = new Set<string>();
  const subagents = new Set<SubagentId>();

  return (record: SessionRecord) =>
    Effect.suspend(() => {
      const ids = newIds(
        record.session.backgroundTasks.map(({ id }) => id),
        commands
      );

      const workers = newIds([...record.subagents.keys()], subagents);
      const stopTasks = ids.length === 0 ? Effect.void : harness.stopBackground?.(ids);
      const stopWorkers = workers.map((id) => harness.stopSubagent?.(id));

      return Effect.forEach(
        [stopTasks, ...stopWorkers],
        (stop) =>
          stop?.pipe(
            Effect.catchTag("HarnessError", (error) =>
              Effect.logWarning(
                `Stopping native work for Polaris Subagent ${sessionId} failed`,
                error
              )
            )
          ) ?? Effect.void,
        { concurrency: "unbounded", discard: true }
      );
    });
};

const stopProgress = (item: LiveItem) =>
  LiveItem.$is("Event")(item) &&
  (DomainEvent.guards.SessionBackgroundTasksChanged(item.envelope.event) ||
    DomainEvent.guards.SubagentStarted(item.envelope.event) ||
    DomainEvent.guards.SubagentEnded(item.envelope.event) ||
    DomainEvent.guards.TurnEnded(item.envelope.event) ||
    DomainEvent.guards.SessionStateChanged(item.envelope.event));

/** Run in the child's reactor lane. A Stop response is not the Harness's report that work ended. */
export const stopChildBackground = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  sessionId: SessionId,
  interruptedTurn?: TurnId
) {
  const entry = rt.live.get(sessionId);
  const current = Effect.map(rt.store.model, (model) => model.sessions.get(sessionId));
  const record = yield* current;

  if (record === undefined) return false;

  if (!waitingOnBackgroundWork(record) && interruptedTurn === undefined) return true;

  if (entry === undefined)
    return !waitingOnBackgroundWork(record) && workingTurn(record)?.id !== interruptedTurn;
  const requestStops = nativeStops(sessionId, entry.session);

  const check = Effect.gen(function* () {
    const latest = yield* current;

    if (latest === undefined || rt.live.get(sessionId) !== entry || entry.stopping) return false;
    yield* requestStops(latest);

    return (
      !waitingOnBackgroundWork(latest) &&
      !latest.turns.some((turn) => turn.id === interruptedTurn && turn.status === "working") &&
      (latest.session.state === "idle" || latest.session.state === "working")
    );
  });

  const confirmed = yield* Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* rt.store.subscribe({ sessionId, filter: stopProgress });

      if (yield* check) return true;

      return Option.isSome(
        yield* changes.pipe(
          Stream.filterEffect(() => check),
          Stream.runHead
        )
      );
    })
  ).pipe(Effect.timeoutOption(rt.config.interruptGrace ?? DEFAULT_INTERRUPT_GRACE));

  if (Option.getOrElse(confirmed, () => false)) return true;

  return yield* rt.stopIdleChildHarness(sessionId, entry);
});
