import { DomainEvent, type SessionId, type SubagentId } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { LiveItem } from "../../store/EventStore.ts";
import { type ReadModel, type SessionRecord } from "../../store/model.ts";
import { DEFAULT_INTERRUPT_GRACE, type EngineRuntime } from "../../engine/runtime.ts";
import { decideSession } from "../../engine/session.ts";
import { clearQueue } from "../../engine/session.queue.ts";
import { childStopPending, needsChildStop } from "../../engine/session.childStop.ts";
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
    const stop = decideSession(record, { type: "child.stopRequested", at });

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
  (DomainEvent.guards.SessionChildStopChanged(item.envelope.event) ||
    DomainEvent.guards.SessionBackgroundTasksChanged(item.envelope.event) ||
    DomainEvent.guards.SubagentStarted(item.envelope.event) ||
    DomainEvent.guards.SubagentEnded(item.envelope.event) ||
    DomainEvent.guards.TurnEnded(item.envelope.event) ||
    DomainEvent.guards.SessionStateChanged(item.envelope.event));

/** Run in the child's reactor lane. A Stop response is not the Harness's report that work ended. */
export const stopChildBackground = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  sessionId: SessionId
) {
  const entry = rt.live.get(sessionId);
  const current = Effect.map(rt.store.model, (model) => model.sessions.get(sessionId));
  const record = yield* current;

  if (record === undefined || !childStopPending(record))
    return record !== undefined && !needsChildStop(record);

  if (entry === undefined) return false;
  const requestStops = nativeStops(sessionId, entry.session);

  const check = Effect.gen(function* () {
    const latest = yield* current;

    if (latest === undefined) return false;

    if (!childStopPending(latest)) return !needsChildStop(latest);

    if (rt.live.get(sessionId) === entry && !entry.stopping) yield* requestStops(latest);

    return false;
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
