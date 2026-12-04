/**
 * The Daemon's side of a Loop (ADR 0122): when a Round is complete it reads the exit condition
 * and commits the reading. Derived from the folds, so a restart reads an unchecked Round again.
 */
import { type Constellation, type ConstellationId, type Loop } from "@polaris/protocol";
import { Context, Effect, Layer, Predicate, Scope } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { commitJournal } from "../delivery/journal.ts";
import { ConstellationOwner } from "../runtime.ts";
import { LoopChecks, readLoop } from "./check.ts";
import { checkDue } from "./model.ts";

export interface LoopRunnerService {
  /** Check every Loop of one Constellation whose Round is complete and unread. */
  readonly refresh: (id: ConstellationId) => Effect.Effect<void>;
}

/** Delivery calls this on every graph event; without the layer only `Checks` Loops advance. */
export class LoopRunner extends Context.Reference<LoopRunnerService>(
  "polaris/daemon/constellation/LoopRunner",
  { defaultValue: () => ({ refresh: () => Effect.void }) }
) {}

const make = Effect.gen(function* () {
  const store = yield* EventStore;
  const owner = yield* ConstellationOwner;
  const checks = yield* LoopChecks;
  const scope = yield* Scope.Scope;
  /** Checks in flight, by Loop: a second graph event never starts the same command twice. */
  const reading = new Set<string>();

  const check = Effect.fnUntraced(function* (graph: Constellation, loop: Loop) {
    const lead = (yield* store.model).sessions.get(graph.leadSessionId)?.session;
    const read = yield* readLoop(graph, loop, lead);

    if (read === null) return;

    // The decider refuses a reading the fold no longer waits for: ended, rechecked or moved on.
    yield* commitJournal(graph.id, {
      type: "loopChecked",
      taskId: loop.taskId,
      round: loop.round,
      reading: read,
    }).pipe(Effect.catchTag("ConstellationRejected", () => Effect.void));
  });

  const refresh = Effect.fn("Constellation.refreshLoops")(function* (id: ConstellationId) {
    const graph = (yield* store.model).constellations.get(id)?.graph;

    if (graph === undefined || graph.hostId !== owner || graph.state !== "running") return;

    for (const loop of graph.loops) {
      const key = `${id}:${loop.taskId}`;

      if (reading.has(key) || Predicate.isTagged(loop.until, "Checks") || !checkDue(graph, loop))
        continue;
      reading.add(key);

      yield* check(graph, loop).pipe(
        Effect.provideService(EventStore, store),
        Effect.provideService(ConstellationOwner, owner),
        Effect.provideService(LoopChecks, checks),
        Effect.catchCause((cause) => Effect.logError("Loop check failed", cause)),
        Effect.ensuring(Effect.sync(() => reading.delete(key))),
        Effect.forkIn(scope)
      );
    }
  });

  return {
    refresh: (id) =>
      refresh(id).pipe(Effect.catchCause((cause) => Effect.logError("Loop refresh failed", cause))),
  } satisfies LoopRunnerService;
});

/** The runner over the store; `LoopChecks` supplies Trust, the checkout and the counts. */
export const loopRunnerLayer = Layer.effect(LoopRunner, make);
