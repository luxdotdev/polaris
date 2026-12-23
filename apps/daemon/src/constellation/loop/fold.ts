/**
 * The Loop fold (ADR 0122): a Loop's Round counter, readings and status are these events folded,
 * and its status is always the Loop machine's state. Nothing is kept outside the event log.
 */
import {
  Constellation,
  type ConstellationEvent,
  Loop,
  type LoopCheckRun,
  LoopRound,
  Task,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { type LoopInput, loopTransition } from "../../engine/loop.ts";
import { declaredTaskData, graphData } from "../data.ts";

export type LoopEvent = Extract<
  ConstellationEvent,
  {
    _tag:
      | "LoopChecked"
      | "LoopCheckStarted"
      | "LoopCheckSpawned"
      | "LoopCheckSettled"
      | "LoopRoundStarted"
      | "LoopExited"
      | "LoopStopped"
      | "LoopCapRaised"
      | "LoopTightened"
      | "LoopRecheckRequested"
      | "LoopEnded"
      | "LoopHandedUp";
  }
>;

const loopData = (loop: Loop) => ({
  taskId: loop.taskId,
  until: loop.until,
  cap: loop.cap,
  round: loop.round,
  status: loop.status,
  rounds: loop.rounds,
  endedBy: loop.endedBy,
  endedReason: loop.endedReason,
  handedUpAt: loop.handedUpAt,
  handedUpReason: loop.handedUpReason,
});

const openRound = (round: number, at: string) =>
  new LoopRound({ round, startedAt: at, reading: null, met: null, checkedAt: null, after: null });

/** Keep one Loop per Task that declares one; a new Loop opens Round 1 when it is declared. */
export const syncLoops = (graph: Constellation, at: string): Constellation => {
  const declared = graph.tasks.filter((task) => task.loop !== null);

  if (declared.length === 0 && graph.loops.length === 0) return graph;

  const loops = declared.flatMap((task) => {
    if (task.loop === null) return [];
    const current = graph.loops.find((loop) => loop.taskId === task.id);

    return [
      current === undefined
        ? new Loop({
            taskId: task.id,
            until: task.loop.until,
            cap: task.loop.cap,
            round: 1,
            status: "running",
            rounds: [openRound(1, at)],
            endedBy: null,
            endedReason: null,
            handedUpAt: null,
            handedUpReason: null,
          })
        : new Loop({ ...loopData(current), until: task.loop.until, cap: task.loop.cap }),
    ];
  });

  return new Constellation({ ...graphData(graph), loops });
};

const input = (event: LoopEvent): LoopInput | null =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      LoopChecked: () => null,
      LoopCheckStarted: () => null,
      LoopCheckSpawned: () => null,
      LoopCheckSettled: () => null,
      LoopRoundStarted: (): LoopInput => ({ type: "NextRound" }),
      LoopExited: (): LoopInput => ({ type: "Exit" }),
      LoopStopped: (e): LoopInput => ({ type: e.cause === "cap" ? "Cap" : "Uncheck" }),
      LoopCapRaised: (): LoopInput => ({ type: "RaiseCap" }),
      LoopTightened: (): LoopInput => ({ type: "Tighten" }),
      LoopRecheckRequested: (): LoopInput => ({ type: "Recheck" }),
      LoopEnded: (): LoopInput => ({ type: "End" }),
      LoopHandedUp: (): LoopInput => ({ type: "HandUp" }),
    })
  );

const patchRound = (loop: Loop, round: number, patch: Partial<typeof LoopRound.Type>) =>
  loop.rounds.map((r) =>
    r.round === round
      ? new LoopRound({
          round: r.round,
          startedAt: r.startedAt,
          reading: r.reading,
          met: r.met,
          checkedAt: r.checkedAt,
          after: r.after,
          run: r.run,
          ...patch,
        })
      : r
  );

/** Changes the run `at.runId` of Round `at.round`, or drops it (`null`); another run is left. */
const patchRun = (
  loop: Loop,
  at: { readonly round: number; readonly runId: string },
  patch: Partial<LoopCheckRun> | null
) => {
  const run = loop.rounds.find((r) => r.round === at.round)?.run;

  return run == null || run.id !== at.runId
    ? loop.rounds
    : patchRound(loop, at.round, { run: patch === null ? null : { ...run, ...patch } });
};

const applied = (loop: Loop, event: LoopEvent): Partial<typeof Loop.Type> =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      LoopChecked: (e) => {
        const run = loop.rounds.find((r) => r.round === e.round)?.run ?? null;

        // A run is read once: the reading that names it is its end. Any other run stays
        // recorded until it is settled, so a check that did not run forgets no process.
        return {
          rounds: patchRound(loop, e.round, {
            reading: e.reading,
            met: e.met,
            checkedAt: e.at,
            after: e.after,
            run: run !== null && run.id === e.runId ? null : run,
          }),
        };
      },
      LoopCheckStarted: (e) => ({ rounds: patchRound(loop, e.round, { run: e.run }) }),
      LoopCheckSpawned: (e) => ({ rounds: patchRun(loop, e, { process: e.process }) }),
      LoopCheckSettled: (e) => ({ rounds: patchRun(loop, e, null) }),
      LoopRoundStarted: (e) => ({
        round: e.round,
        rounds: [...loop.rounds.filter((r) => r.round !== e.round), openRound(e.round, e.at)],
      }),
      LoopExited: () => ({}),
      LoopStopped: () => ({}),
      LoopCapRaised: (e) => ({ cap: e.cap }),
      LoopTightened: (e) => ({ until: e.until }),
      LoopRecheckRequested: (e) => ({
        rounds: patchRound(loop, e.round, { reading: null, met: null, checkedAt: null }),
      }),
      LoopEnded: (e) => ({ endedBy: e.by, endedReason: e.reason }),
      LoopHandedUp: (e) => ({ handedUpAt: e.at, handedUpReason: e.reason }),
    })
  );

/** A raised cap or a tightened condition is the Task's own definition from then on. */
const redefined = (
  tasks: ReadonlyArray<Task>,
  event: LoopEvent,
  { until, cap }: Loop
): ReadonlyArray<Task> =>
  !Predicate.isTagged(event, "LoopCapRaised") && !Predicate.isTagged(event, "LoopTightened")
    ? tasks
    : tasks.map((task) =>
        task.id === event.taskId && task.loop !== null
          ? new Task({
              ...declaredTaskData(task),
              loop: { until, cap },
              revision: task.revision,
              canceled: task.canceled,
            })
          : task
      );

export const foldLoop = (graph: Constellation, event: LoopEvent): Constellation => {
  const loop = graph.loops.find((l) => l.taskId === event.taskId);

  if (loop === undefined) return graph;
  const step = input(event);
  const status = step === null ? loop.status : (loopTransition(loop.status, step) ?? loop.status);
  // A hand-up belongs to the stop it was made in: leaving that stop clears it.
  const waiting = status === "capped" || status === "unchecked";

  const kept = loopData(loop);

  const next = new Loop({
    ...kept,
    handedUpAt: waiting ? kept.handedUpAt : null,
    handedUpReason: waiting ? kept.handedUpReason : null,
    ...applied(loop, event),
    status,
  });

  return new Constellation({
    ...graphData(graph),
    tasks: redefined(graph.tasks, event, next),
    loops: graph.loops.map((l) => (l.taskId === next.taskId ? next : l)),
  });
};
