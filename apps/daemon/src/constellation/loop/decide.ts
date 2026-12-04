/**
 * Loop decisions (ADR 0122): the Daemon's check after a Round and what follows it, and the
 * Lead's or user's End, RaiseCap, Recheck and HandUp. Status changes go through the Loop machine.
 */
import {
  ConstellationEvent,
  ExitCondition,
  type Loop,
  LoopAction,
  type LoopReading,
  NotificationItem,
  type TaskId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import type { GraphCommand } from "../../engine/constellation.inputs.ts";
import { type LoopInput, loopTransition } from "../../engine/loop.ts";
import type { GraphDecision } from "../decision.ts";
import { checkDue, checksReading, loopOf, metBy, notRun, roundAttempts } from "./model.ts";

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
const checked = (d: GraphDecision, loop: Loop, reading: LoopReading) => {
  const attempts = roundAttempts(d.record.graph, loop) ?? [];
  const met = metBy(loop.until, reading);

  d.emit(
    ConstellationEvent.cases.LoopChecked.make({
      ...fields(d, loop),
      reading,
      met,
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
  } else nextRound(d, loop);
};

/**
 * After any decision: a Loop that reads its Round's checks is checked here, from the fold alone.
 * A command or a count is the Daemon's to run; its reading arrives through the journal.
 */
export const advanceLoops = (d: GraphDecision) => {
  for (const { taskId } of d.record.graph.loops) {
    const loop = loopOf(d.record.graph, taskId);

    if (
      loop === undefined ||
      !Predicate.isTagged(loop.until, "Checks") ||
      !checkDue(d.record.graph, loop)
    )
      continue;
    checked(d, loop, checksReading(roundAttempts(d.record.graph, loop) ?? []));
  }
};

/** A reading of the Loop's own condition; `Checks` is read from the fold, never handed in. */
const answers = (until: ExitCondition, reading: LoopReading) =>
  ExitCondition.match(until, {
    Command: ({ command }) => Predicate.isTagged(reading, "Command") && reading.command === command,
    Count: () => Predicate.isTagged(reading, "Count"),
    Checks: () => false,
  });

/** The Daemon's reading of a command or a count, for the Round it ran after. */
export const loopChecked = (
  d: GraphDecision,
  input: { readonly taskId: TaskId; readonly round: number; readonly reading: LoopReading }
) => {
  const loop = loopOf(d.record.graph, input.taskId);

  if (
    loop === undefined ||
    loop.round !== input.round ||
    !checkDue(d.record.graph, loop) ||
    !answers(loop.until, input.reading)
  )
    d.reject(
      "E-LOOP-CHECK",
      `Loop ${input.taskId} is not waiting on this check of round ${input.round}`,
      "Check a running Loop's complete Round once, with its own exit condition."
    );
  else checked(d, loop, input.reading);
};

const refuse = (d: GraphDecision, loop: Loop, input: LoopInput) =>
  d.reject(
    "E-LOOP-STATE",
    `Loop ${loop.taskId} is ${loop.status}; it cannot ${input.type}`,
    "Read status: end or raise the cap of a running or stopped Loop, recheck one whose check did not run, hand up a stopped one."
  );

const by = (d: GraphDecision) => ({
  by: d.ctx.binding.kind === "user" ? ("user" as const) : ("lead" as const),
  actor: d.actor(),
});

const raiseCap = (d: GraphDecision, loop: Loop, cap: number) => {
  if (loopTransition(loop.status, { type: "RaiseCap" }) === null)
    return refuse(d, loop, { type: "RaiseCap" });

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

const handUp = (d: GraphDecision, loop: Loop, reason: string | null) => {
  if (d.ctx.binding.kind !== "session" || d.ctx.binding.sessionId !== d.record.graph.leadSessionId)
    return d.reject(
      "E-AUTHORITY",
      "Only the current Lead can hand up a Loop",
      "Use the Lead binding."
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
    Recheck: () => {
      if (loopTransition(loop.status, { type: "Recheck" }) === null)
        refuse(d, loop, { type: "Recheck" });
      else
        d.emit(
          ConstellationEvent.cases.LoopRecheckRequested.make({ ...fields(d, loop), ...by(d) })
        );
    },
    HandUp: ({ reason }) => handUp(d, loop, reason),
  });
};
