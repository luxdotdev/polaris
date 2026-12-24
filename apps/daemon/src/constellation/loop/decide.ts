/**
 * Loop decisions (ADR 0122): the Daemon's check after a Round and what follows it, and the
 * Lead's or user's End, RaiseCap, Tighten, Recheck and HandUp. Status changes go through the Loop machine.
 */
import {
  ConstellationEvent,
  ExitCondition,
  type Loop,
  LoopAction,
  type LoopBasis,
  type LoopCheckProcess,
  type LoopCheckSettlement,
  type LoopReading,
  NotificationItem,
  type TaskId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { GraphCommand } from "../../engine/constellation.inputs.ts";
import { type LoopInput, loopTransition } from "../../engine/loop.ts";
import type { GraphDecision } from "../decision.ts";
import { userPauseRefusal } from "../userPause.ts";
import { conditionText } from "./format.ts";
import {
  basisCurrent,
  checkDue,
  checksReading,
  currentRound,
  loopOf,
  metBy,
  notRun,
  roundAttempts,
  roundBasis,
  tighter,
} from "./model.ts";

const fields = (d: GraphDecision, loop: Loop) => ({
  ...d.fields(),
  taskId: loop.taskId,
  round: loop.round,
  at: d.ctx.now,
});

const tell = (
  d: GraphDecision,
  loop: Loop,
  round: number,
  outcome: "round" | "exited" | "capped" | "unchecked"
) => d.notify(NotificationItem.cases.Loop.make({ taskId: loop.taskId, round, outcome }));

const nextRound = (d: GraphDecision, loop: Loop) => {
  d.emit(
    ConstellationEvent.cases.LoopRoundStarted.make({ ...fields(d, loop), round: loop.round + 1 })
  );
  tell(d, loop, loop.round + 1, "round");
};

/** Record a reading and what it leads to: exit, the next Round, or a stop for the Lead. */
const checked = (
  d: GraphDecision,
  loop: Loop,
  reading: LoopReading,
  basis: LoopBasis,
  runId: string | null
) => {
  const attempts = roundAttempts(d.record.graph, loop) ?? [];
  const met = metBy(loop.until, reading);

  d.emit(
    ConstellationEvent.cases.LoopChecked.make({
      ...fields(d, loop),
      reading,
      met,
      basis,
      runId,
      // The Task accepted last completed the Round.
      after:
        attempts.toSorted((a, b) => (a.endedAt ?? "").localeCompare(b.endedAt ?? "")).at(-1)
          ?.taskId ?? null,
    })
  );

  if (notRun(reading)) {
    d.emit(ConstellationEvent.cases.LoopStopped.make({ ...fields(d, loop), cause: "check" }));
    tell(d, loop, loop.round, "unchecked");
  } else if (met) {
    d.emit(ConstellationEvent.cases.LoopExited.make(fields(d, loop)));
    tell(d, loop, loop.round, "exited");
  } else if (loop.round >= loop.cap) {
    d.emit(ConstellationEvent.cases.LoopStopped.make({ ...fields(d, loop), cause: "cap" }));
    tell(d, loop, loop.round, "capped");
  } else if (d.record.graph.state !== "paused") nextRound(d, loop);
};

/**
 * After any decision: a Loop that reads its Round's checks is checked here, from the fold alone.
 * A command or a count is the Daemon's to run; its reading arrives through the journal.
 */
export const advanceLoops = (d: GraphDecision) => {
  if (d.record.graph.state === "paused") return;

  for (const loop of d.record.graph.loops) {
    if (loop.status !== "running") continue;
    const round = currentRound(loop);

    // A check that finished during Pause already recorded its reading. Don't run it again.
    if (round?.met === false && round.reading !== null && !notRun(round.reading)) {
      nextRound(d, loop);
      continue;
    }

    if (!Predicate.isTagged(loop.until, "Checks") || !checkDue(d.record.graph, loop)) continue;
    checked(
      d,
      loop,
      checksReading(roundAttempts(d.record.graph, loop) ?? []),
      { attempts: roundBasis(d.record.graph, loop), head: null },
      null
    );
  }
};

/** A reading of the Loop's own condition; `Checks` is read from the fold, never handed in. */
const answers = (until: ExitCondition, reading: LoopReading) =>
  ExitCondition.match(until, {
    Command: ({ command }) => Predicate.isTagged(reading, "Command") && reading.command === command,
    Count: () => Predicate.isTagged(reading, "Count"),
    Checks: () => false,
  });

const stale = (d: GraphDecision, taskId: TaskId, round: number, why: string) =>
  d.reject(
    "E-LOOP-CHECK",
    `Loop ${taskId} is not waiting on this check of round ${round}: ${why}`,
    "Check a running Loop's complete Round once, with its own exit condition, as the Round stands."
  );

/** The Loop when `round` is its complete, unread Round and `basis` is that Round as it stands. */
const awaited = (
  d: GraphDecision,
  input: { readonly taskId: TaskId; readonly round: number },
  basis: LoopBasis
) => {
  const loop = loopOf(d.record.graph, input.taskId);

  if (loop === undefined || loop.round !== input.round || !checkDue(d.record.graph, loop)) {
    stale(d, input.taskId, input.round, "its Round is not complete and unread");

    return undefined;
  }

  if (!basisCurrent(d.record.graph, loop, basis)) {
    stale(d, input.taskId, input.round, "the Round's accepted Attempts changed since it was read");

    return undefined;
  }

  return loop;
};

/** A command that ran is read by the run the fold recorded with its process, on its own basis. */
const ranBy = (loop: Loop, reading: LoopReading, basis: LoopBasis, runId: string | null) => {
  if (!Predicate.isTagged(reading, "Command") || reading.exitCode === null) return runId === null;
  const run = currentRound(loop)?.run;

  return (
    run != null &&
    run.id === runId &&
    run.process !== null &&
    run.basis.head === basis.head &&
    run.basis.attempts.toSorted().join("\n") === basis.attempts.toSorted().join("\n")
  );
};

/** The Daemon's reading of a command or a count, for the Round it ran after. */
export const loopChecked = (
  d: GraphDecision,
  input: {
    readonly taskId: TaskId;
    readonly round: number;
    readonly reading: LoopReading;
    readonly basis: LoopBasis;
    readonly runId: string | null;
  }
) => {
  const loop = awaited(d, input, input.basis);

  if (loop === undefined) return;

  if (!answers(loop.until, input.reading))
    stale(d, input.taskId, input.round, "the reading is not of its exit condition");
  else if (!ranBy(loop, input.reading, input.basis, input.runId))
    stale(d, input.taskId, input.round, "the reading is not of the run recorded for it");
  else checked(d, loop, input.reading, input.basis, input.runId);
};

/** The Daemon is about to run a command check: the run is recorded before anything is spawned. */
export const loopCheckStarted = (
  d: GraphDecision,
  input: {
    readonly taskId: TaskId;
    readonly round: number;
    readonly run: { readonly id: string; readonly basis: LoopBasis };
    readonly replaces: string | null;
  }
) => {
  const loop = awaited(d, input, input.run.basis);

  if (loop === undefined) return;

  if (d.record.graph.state === "paused")
    stale(d, input.taskId, input.round, "the Constellation is paused");
  else if (!Predicate.isTagged(loop.until, "Command"))
    stale(d, input.taskId, input.round, "its exit condition is not a command");
  else if ((currentRound(loop)?.run?.id ?? null) !== input.replaces)
    stale(d, input.taskId, input.round, "another run of this check is recorded and not settled");
  else
    d.emit(
      ConstellationEvent.cases.LoopCheckStarted.make({
        ...fields(d, loop),
        run: { id: input.run.id, basis: input.run.basis, process: null },
        replaces: input.replaces,
      })
    );
};

type RunInput = { readonly taskId: TaskId; readonly round: number; readonly runId: string };

/** The recorded run an input names, in whatever state its Loop is; undefined when it is over. */
const recordedRun = (d: GraphDecision, input: RunInput) => {
  const run = loopOf(d.record.graph, input.taskId)?.rounds.find(
    (r) => r.round === input.round
  )?.run;

  return run != null && run.id === input.runId ? run : undefined;
};

const runFields = (d: GraphDecision, input: RunInput) => ({
  ...d.fields(),
  taskId: input.taskId,
  round: input.round,
  runId: input.runId,
  at: d.ctx.now,
});

/**
 * The run's process exists, held: once this is recorded the Daemon lets the command run. It is
 * taken while the run is the Round's, whatever else changed, so no process goes unrecorded.
 */
export const loopCheckSpawned = (
  d: GraphDecision,
  input: RunInput & { readonly process: LoopCheckProcess }
) => {
  if (recordedRun(d, input)?.process !== null)
    stale(d, input.taskId, input.round, "no run of that id waits for its process");
  else
    d.emit(
      ConstellationEvent.cases.LoopCheckSpawned.make({
        ...runFields(d, input),
        process: input.process,
      })
    );
};

/**
 * A run nothing read is over. Taken in any Loop status: an ended Loop's run is settled too.
 * `unspawned` is for a run with no process recorded, and for no other.
 */
export const loopCheckSettled = (
  d: GraphDecision,
  input: RunInput & { readonly outcome: LoopCheckSettlement }
) => {
  const run = recordedRun(d, input);

  if (run === undefined) stale(d, input.taskId, input.round, "no run of that id is recorded");
  else if ((run.process === null) !== (input.outcome === "unspawned"))
    stale(d, input.taskId, input.round, "the settlement is not of the run as it is recorded");
  else
    d.emit(
      ConstellationEvent.cases.LoopCheckSettled.make({
        ...runFields(d, input),
        outcome: input.outcome,
      })
    );
};

const refuse = (d: GraphDecision, loop: Loop, input: LoopInput) =>
  d.reject(
    "E-LOOP-STATE",
    `Loop ${loop.taskId} is ${loop.status}; it cannot ${input.type}`,
    "Read status: end, tighten or raise the cap of a running or stopped Loop, recheck one whose check did not run, hand up a stopped one."
  );

/** A recheck would run beside a run nobody confirmed ended: it waits for the settlement. */
const unsettled = (d: GraphDecision, loop: Loop) =>
  d.reject(
    "E-LOOP-RUN",
    `Loop ${loop.taskId}: an earlier run of its check is still recorded and could not be confirmed ended, so a recheck would run beside it`,
    "Polaris settles the run once this Host's processes can be read; recheck after that, or end the Loop."
  );

const by = (d: GraphDecision) => ({
  by: d.ctx.binding.kind === "user" ? ("user" as const) : ("lead" as const),
  actor: d.actor(),
});

const raiseCap = (d: GraphDecision, loop: Loop, cap: number) => {
  if (loopTransition(loop.status, { type: "RaiseCap" }) === null)
    return refuse(d, loop, { type: "RaiseCap" });

  if (
    loop.status === "capped" &&
    d.record.graph.state === "paused" &&
    d.ctx.binding.kind !== "user"
  ) {
    const refused = userPauseRefusal(d.record.graph, d.ctx.binding);

    return refused === null
      ? d.reject(
          "E-STATE",
          "Cannot start a Round in a paused Constellation",
          "Resume the Constellation before raising the cap."
        )
      : d.reject(refused.code, refused.message, refused.fix);
  }

  if (cap <= loop.cap)
    return d.reject(
      "E-LOOP-CAP",
      `Loop ${loop.taskId}'s cap is already ${loop.cap}`,
      `Raise it above ${loop.cap}.`
    );

  d.emit(
    ConstellationEvent.cases.LoopCapRaised.make({
      ...d.fields(),
      taskId: loop.taskId,
      cap,
      at: d.ctx.now,
      ...by(d),
    })
  );

  // A Loop stopped at its cap runs the Round the new cap allows.
  if (loop.status === "capped") nextRound(d, loop);
};

/** A refusal reaches readers who may not have the command's author's text, so it isn't quoted. */
const currentText = (until: ExitCondition) =>
  ExitCondition.guards.Command(until) ? "until its command passes" : conditionText(until);

/** A stricter count for the Rounds still to run; the reading of a Round already checked stands. */
const tighten = (d: GraphDecision, loop: Loop, until: ExitCondition) => {
  if (loopTransition(loop.status, { type: "Tighten" }) === null)
    return refuse(d, loop, { type: "Tighten" });

  if (!tighter(loop.until, until))
    return d.reject(
      "E-LOOP-LOOSER",
      `Loop ${loop.taskId} runs ${currentText(loop.until)}; ${conditionText(until)} is not a tighter form of that`,
      ExitCondition.guards.Count(loop.until)
        ? "Give a Count with a lower severity, a lower atMost, or both, and neither one higher. To loosen it, end the Loop and plan another."
        : "Only a Count can be tightened. End the Loop and plan another with the condition you need."
    );

  d.emit(ConstellationEvent.cases.LoopTightened.make({ ...fields(d, loop), until, ...by(d) }));
};

const handUp = (d: GraphDecision, loop: Loop, reason: string | null) => {
  if (d.ctx.binding.kind !== "session" || d.ctx.binding.sessionId !== d.record.graph.leadSessionId)
    return d.reject(
      "E-AUTHORITY",
      "Only the current Lead can hand up a Loop",
      "Only the Lead hands up a Loop; ask the Lead to."
    );

  if (loopTransition(loop.status, { type: "HandUp" }) === null)
    return refuse(d, loop, { type: "HandUp" });

  if (loop.handedUpAt === null)
    d.emit(ConstellationEvent.cases.LoopHandedUp.make({ ...fields(d, loop), reason }));
};

export const loopAction = (d: GraphDecision, command: GraphCommand<"Loop">) => {
  const loop = loopOf(d.record.graph, command.taskId);
  const task = d.record.graph.tasks.find((t) => t.id === command.taskId);

  if (loop === undefined || task === undefined || task.canceled) {
    d.reject(
      "E-LOOP-UNKNOWN",
      `Task ${command.taskId} is not a Loop`,
      "Name a Loop from status, or plan one with loop { until, cap } on a parent."
    );

    return;
  }

  LoopAction.match(command.action, {
    End: ({ reason }) => {
      if (loopTransition(loop.status, { type: "End" }) === null) refuse(d, loop, { type: "End" });
      else
        d.emit(ConstellationEvent.cases.LoopEnded.make({ ...fields(d, loop), reason, ...by(d) }));
    },
    RaiseCap: ({ cap }) => raiseCap(d, loop, cap),
    Tighten: ({ until }) => tighten(d, loop, until),
    Recheck: () => {
      if (loopTransition(loop.status, { type: "Recheck" }) === null)
        refuse(d, loop, { type: "Recheck" });
      else if (currentRound(loop)?.run != null) unsettled(d, loop);
      else
        d.emit(
          ConstellationEvent.cases.LoopRecheckRequested.make({ ...fields(d, loop), ...by(d) })
        );
    },
    HandUp: ({ reason }) => handUp(d, loop, reason),
  });
};
