/**
 * The Daemon's side of a Loop (ADR 0122): when a Round is complete it reads the exit condition
 * and commits the reading. Derived from the folds, so a restart reads an unchecked Round again.
 */
import {
  type ConstellationId,
  ExitCondition,
  type LoopBasis,
  type LoopCheckRun,
  LoopReading,
  type TaskId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Predicate, Scope } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { commitJournal } from "../delivery/journal.ts";
import { ConstellationOwner } from "../runtime.ts";
import { checkCommand, LoopChecks, readCount } from "./check.ts";
import { basisCurrent, checkDue, currentRound, loopOf, roundBasis } from "./model.ts";
import { settleLoopRun } from "./process.ts";

export interface LoopRunnerService {
  /** Check every Loop of one Constellation whose Round is complete and unread. */
  readonly refresh: (id: ConstellationId) => Effect.Effect<void>;
}

/** Delivery calls this on every graph event; without the layer only `Checks` Loops advance. */
export class LoopRunner extends Context.Reference<LoopRunnerService>(
  "polaris/daemon/constellation/LoopRunner",
  { defaultValue: () => ({ refresh: () => Effect.void }) }
) {}

/** How often one check is taken up again when the Round it read is no longer the Round. */
const TRIES = 5;

/** How many runs may be thrown away because the checkout's head moved under them. */
const MOVES = 2;

/** `idle`: no check is due. `again`: what was read is not the Round as it stands. */
type Step = "read" | "idle" | "again" | "moved";

const unread = (command: string, summary: string) =>
  LoopReading.cases.Command.make({ command, exitCode: null, summary, count: null });

const make = Effect.gen(function* () {
  const store = yield* EventStore;
  const owner = yield* ConstellationOwner;
  const checks = yield* LoopChecks;
  const scope = yield* Scope.Scope;
  /** Checks in flight, by Loop: a second graph event never starts the same command twice. */
  const reading = new Set<string>();

  /** The Loop and its Lead, when its Round is complete and unread on this Host. */
  const due = Effect.fnUntraced(function* (id: ConstellationId, taskId: TaskId) {
    const model = yield* store.model;
    const graph = model.constellations.get(id)?.graph;

    if (graph === undefined || graph.hostId !== owner || graph.state !== "running") return null;
    const loop = graph.loops.find((l) => l.taskId === taskId);

    if (loop === undefined || !checkDue(graph, loop)) return null;

    return { graph, loop, model, lead: model.sessions.get(graph.leadSessionId)?.session };
  });

  /** Ends what an earlier Daemon left of a recorded run, if it is still that run's process. */
  const settle = (run: LoopCheckRun) =>
    Effect.promise(() => settleLoopRun(run.process, checks.processes));

  /**
   * Settles every recorded run no check will read or replace: an ended Loop's, an earlier
   * Round's, one whose check is no longer due. Whatever the Constellation's state.
   */
  const sweep = Effect.fnUntraced(function* (id: ConstellationId) {
    const graph = (yield* store.model).constellations.get(id)?.graph;

    if (graph === undefined || graph.hostId !== owner) return;

    for (const loop of graph.loops) {
      // This Daemon's own check of the Loop is running: its run is not left behind.
      if (reading.has(`${id}:${loop.taskId}`)) continue;
      const replaced = graph.state === "running" && checkDue(graph, loop) ? loop.round : null;

      for (const { round, run } of loop.rounds) {
        if (run == null || round === replaced) continue;
        const outcome = yield* settle(run);

        if (outcome === "unreadable") {
          yield* Effect.logWarning(`Loop ${loop.taskId}: run ${run.id} could not be settled`);
          continue;
        }

        yield* commitJournal(id, {
          type: "loopCheckSettled",
          taskId: loop.taskId,
          round,
          runId: run.id,
          outcome,
        }).pipe(Effect.catchTag("ConstellationRejected", () => Effect.void));
      }
    }
  });

  /** Settles this Daemon's own run `runId`, whose process (if it had one) it has just ended. */
  const ownRunOver = Effect.fnUntraced(function* (
    id: ConstellationId,
    taskId: TaskId,
    round: number,
    runId: string
  ) {
    const graph = (yield* store.model).constellations.get(id)?.graph;
    const loop = graph === undefined ? undefined : loopOf(graph, taskId);
    const run = loop?.rounds.find((r) => r.round === round)?.run;

    if (run == null || run.id !== runId) return;

    yield* commitJournal(id, {
      type: "loopCheckSettled",
      taskId,
      round,
      runId,
      outcome: run.process === null ? "unspawned" : "ended",
    }).pipe(Effect.catchTag("ConstellationRejected", () => Effect.void));
  });

  // The decider refuses a reading the fold no longer waits for: ended, rechecked or moved on.
  const commit = (
    id: ConstellationId,
    input: {
      readonly taskId: TaskId;
      readonly round: number;
      readonly reading: LoopReading;
      readonly basis: LoopBasis;
      readonly runId: string | null;
    },
    current?: (model: ReadModel) => boolean
  ) =>
    commitJournal(id, { type: "loopChecked", ...input }, current).pipe(
      Effect.map((result): Step =>
        current !== undefined &&
        Predicate.isTagged(result, "Committed") &&
        result.envelopes.length === 0
          ? "again"
          : "read"
      ),
      Effect.catchTag("ConstellationRejected", () => Effect.succeed<Step>("again"))
    );

  const counted = Effect.fnUntraced(
    function* (id: ConstellationId, taskId: TaskId) {
      const at = yield* due(id, taskId);

      if (at === null || !Predicate.isTagged(at.loop.until, "Count")) return "idle" satisfies Step;
      const { graph, loop, lead, model: before } = at;
      const { workspaceId } = graph;
      const book = before.vulnerabilities?.get(workspaceId);
      const { basis, reading } = yield* readCount(graph, at.loop.until.of, taskId);

      return yield* commit(
        id,
        {
          taskId,
          round: loop.round,
          reading,
          basis: { attempts: roundBasis(graph, loop), ...basis },
          runId: null,
        },
        (model) => {
          const now = model.sessions.get(graph.leadSessionId)?.session;

          // The batch can see changes that store.model has not published yet.
          return (
            model.vulnerabilities?.get(workspaceId) === book &&
            model.constellations.get(id) === before.constellations.get(id) &&
            model.workspaces.get(workspaceId) === before.workspaces.get(workspaceId) &&
            model.worktrees === before.worktrees &&
            model.worktreeGenerations?.get(workspaceId) ===
              before.worktreeGenerations?.get(workspaceId) &&
            now?.workspaceId === lead?.workspaceId &&
            now?.cwd === lead?.cwd &&
            now?.worktreeId === lead?.worktreeId
          );
        }
      );
    },
    Effect.repeat({ while: (step: Step) => step === "again" })
  );

  /** One run of the command: an earlier run is settled first, and this one recorded before it. */
  const commanded = Effect.fnUntraced(function* (
    id: ConstellationId,
    taskId: TaskId,
    command: string
  ) {
    const at = yield* due(id, taskId);

    if (at === null) return "idle" satisfies Step;
    const { graph, loop } = at;
    const attempts = roundBasis(graph, loop);
    const previous = currentRound(loop)?.run ?? null;
    const runId = crypto.randomUUID();
    const round = loop.round;

    // A run whose process can't be told apart is neither killed nor run beside: the Loop stops.
    if (previous !== null && (yield* settle(previous)) === "unreadable")
      return yield* commit(id, {
        taskId,
        round,
        reading: unread(command, "an earlier run of it could not be confirmed ended"),
        basis: { attempts, head: null },
        runId: null,
      });

    const outcome = yield* checkCommand(graph, command, at.lead, {
      lead: due(id, taskId).pipe(
        Effect.map((now) =>
          now !== null &&
          now.loop.round === loop.round &&
          basisCurrent(now.graph, now.loop, { attempts, head: null }) &&
          (currentRound(now.loop)?.run?.id ?? null) === (previous?.id ?? null)
            ? now.lead
            : ("superseded" as const)
        )
      ),
      starting: (head) =>
        commitJournal(id, {
          type: "loopCheckStarted",
          taskId,
          round,
          run: { id: runId, basis: { attempts, head } },
          replaces: previous?.id ?? null,
        }).pipe(
          Effect.as(true),
          Effect.catchTag("ConstellationRejected", () => Effect.succeed(false))
        ),
      spawned: (process) =>
        commitJournal(id, { type: "loopCheckSpawned", taskId, round, runId, process }).pipe(
          Effect.as(true),
          Effect.catchTag("ConstellationRejected", () => Effect.succeed(false))
        ),
    });

    if (outcome.kind === "superseded") return "again" satisfies Step;

    if (outcome.kind === "moved") return "moved" satisfies Step;
    const ran = Predicate.isTagged(outcome.reading, "Command") && outcome.reading.exitCode !== null;

    // A run no reading will name is over here: its process was ended, or it never had one.
    if (!ran) yield* ownRunOver(id, taskId, round, runId);

    return yield* commit(id, {
      taskId,
      round: loop.round,
      reading: outcome.reading,
      basis: { attempts, head: ran ? outcome.head : null },
      runId: ran ? runId : null,
    });
  });

  /** Says the check did not run, so the Loop stops unchecked instead of waiting unread. */
  const gaveUp = Effect.fnUntraced(function* (
    id: ConstellationId,
    taskId: TaskId,
    command: string,
    summary: string
  ) {
    const at = yield* due(id, taskId);

    if (at === null) return;

    yield* commit(id, {
      taskId,
      round: at.loop.round,
      reading: unread(command, summary),
      basis: { attempts: roundBasis(at.graph, at.loop), head: null },
      runId: null,
    });
  });

  /** A reading is of one Round state and one commit: a run of anything else is run again. */
  const check = Effect.fnUntraced(function* (id: ConstellationId, taskId: TaskId, command: string) {
    let moved = 0;

    for (let attempt = 0; attempt < TRIES; attempt += 1) {
      const step = yield* commanded(id, taskId, command);

      if (step === "read" || step === "idle") return step;

      if (step === "moved" && (moved += 1) > MOVES)
        return yield* gaveUp(id, taskId, command, "the checkout kept changing while it ran").pipe(
          Effect.as<Step>("read")
        );
    }

    return yield* gaveUp(id, taskId, command, "the Round kept changing while it ran").pipe(
      Effect.as<Step>("read")
    );
  });

  // Every delivery pass runs this and most change nothing: only a check that runs has a span (ENG-1333).
  const refresh: (id: ConstellationId) => Effect.Effect<void> = Effect.fnUntraced(function* (
    id: ConstellationId
  ) {
    yield* sweep(id).pipe(
      Effect.provideService(EventStore, store),
      Effect.provideService(ConstellationOwner, owner),
      Effect.catchCause((cause) => Effect.logError("Loop run sweep failed", cause))
    );
    const graph = (yield* store.model).constellations.get(id)?.graph;

    if (graph === undefined || graph.hostId !== owner || graph.state !== "running") return;

    for (const loop of graph.loops) {
      const key = `${id}:${loop.taskId}`;
      const until = loop.until;

      if (reading.has(key) || Predicate.isTagged(until, "Checks") || !checkDue(graph, loop))
        continue;
      reading.add(key);

      const run = ExitCondition.match(until, {
        Command: ({ command }) => check(id, loop.taskId, command),
        Count: () => counted(id, loop.taskId),
        Checks: (): ReturnType<typeof commit> => Effect.succeed("read"),
      });

      yield* run.pipe(
        Effect.withSpan("Constellation.checkLoop"),
        Effect.ensuring(Effect.sync(() => reading.delete(key))),
        // A Round completed while this check was ending went unseen behind `reading`.
        Effect.flatMap((step) => (step === "idle" ? refresh(id) : Effect.void)),
        Effect.provideService(EventStore, store),
        Effect.provideService(ConstellationOwner, owner),
        Effect.provideService(LoopChecks, checks),
        Effect.catchCause((cause) => Effect.logError("Loop check failed", cause)),
        Effect.forkIn(scope)
      );
    }
  });

  return {
    refresh: (id) =>
      refresh(id).pipe(Effect.catchCause((cause) => Effect.logError("Loop refresh failed", cause))),
  } satisfies LoopRunnerService;
});

/** The runner over the store; `LoopChecks` supplies the checkout and the counts. */
export const loopRunnerLayer = Layer.effect(LoopRunner, make);
