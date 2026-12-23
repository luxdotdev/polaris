/**
 * The Loop half of the independent reference fold (ADR 0122). It keeps a Round counter per
 * Loop and throws when the log does something a Loop may not, without the decider's helpers.
 */
import { type ConstellationEvent, ExitCondition, LoopReading } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { RefBar, Reference, RefLoop } from "./constellation.reference.testing.ts";

type LoopEvent = Extract<ConstellationEvent, { _tag: `Loop${string}` }>;

const STOPPED = new Set(["capped", "unchecked"]);

const fail = (what: string): never => {
  throw new Error(`reference: ${what}`);
};

const under = (ref: Reference, loopId: string, taskId: string) => {
  let parent = ref.tasks.get(taskId)?.parent ?? null;

  while (parent !== null) {
    if (parent === loopId) return true;
    parent = ref.tasks.get(parent)?.parent ?? null;
  }

  return false;
};

/** The Loop that holds a Task, by ancestry. */
export const referenceLoop = (ref: Reference, taskId: string): RefLoop | undefined =>
  [...ref.loops.values()].find((loop) => under(ref, loop.taskId, taskId));

/** The Tasks that run in a Loop's current Round: live leaves, less other Rounds' fix Tasks. */
const roundLeaves = (ref: Reference, loop: RefLoop) =>
  [...ref.tasks.values()].filter(
    (task) =>
      under(ref, loop.taskId, task.id) &&
      !task.canceled &&
      ![...ref.tasks.values()].some((child) => child.parent === task.id && !child.canceled) &&
      (task.round === null || task.round === loop.round)
  );

const latestOn = (ref: Reference, taskId: string) =>
  [...ref.attempts.values()].findLast((a) => a.taskId === taskId);

export const referenceRoundComplete = (ref: Reference, loop: RefLoop) => {
  const leaves = roundLeaves(ref, loop);

  return (
    leaves.length > 0 &&
    leaves.every((task) => {
      const attempt = latestOn(ref, task.id);

      return attempt?.state === "accepted" && attempt.round === loop.round;
    })
  );
};

/** A fixed child's acceptance from an earlier Round does not count while the Loop counts Rounds. */
export const referenceStale = (ref: Reference, taskId: string, round: number | null) => {
  const loop = referenceLoop(ref, taskId);

  return (
    loop !== undefined &&
    loop.status !== "ended" &&
    ref.tasks.get(taskId)?.round === null &&
    round !== loop.round
  );
};

/** Declared Loops follow their Tasks: a new one opens Round 1 running. */
export const syncReferenceLoops = (ref: Reference) => {
  for (const task of ref.tasks.values()) {
    const old = ref.loops.get(task.id);

    if (task.cap === null) ref.loops.delete(task.id);
    else if (old === undefined)
      ref.loops.set(task.id, {
        taskId: task.id,
        cap: task.cap,
        bar: task.bar,
        round: 1,
        status: "running",
        verdicts: new Map(),
        runs: new Map(),
        handedUp: false,
      });
    else {
      old.cap = task.cap;
      old.bar = task.bar;
    }
  }
};

/** The accepted Attempts of the Loop's Round as the reference sees them, sorted. */
export const referenceRoundIds = (ref: Reference, loop: RefLoop) =>
  roundLeaves(ref, loop)
    .map((task) => latestOn(ref, task.id)?.id ?? "")
    .toSorted();

const sameIds = (ref: Reference, loop: RefLoop, attempts: ReadonlyArray<string>) =>
  JSON.stringify(referenceRoundIds(ref, loop)) === JSON.stringify([...attempts].toSorted());

/** The Round's recorded run whose process is recorded too, started on the Round as it stands. */
export const referenceRun = (ref: Reference, loop: RefLoop) => {
  const run = loop.runs.get(loop.round);

  return run !== undefined && run.spawned && sameIds(ref, loop, run.attempts) ? run.id : null;
};

const waiting = (ref: Reference, loop: RefLoop, round: number) => {
  if (loop.status !== "running" || round !== loop.round || loop.verdicts.has(round))
    fail("a Loop was checked outside its running, unchecked Round");

  if (!referenceRoundComplete(ref, loop)) fail("a Loop was checked before its Round completed");
};

const checkStarted = (
  ref: Reference,
  loop: RefLoop,
  e: Extract<LoopEvent, { _tag: "LoopCheckStarted" }>
) => {
  waiting(ref, loop, e.round);

  if (!sameIds(ref, loop, e.run.basis.attempts))
    fail("a check started on Attempts that are not the Round's");

  if ((loop.runs.get(e.round)?.id ?? null) !== e.replaces)
    fail("a check started without naming the run it replaces");

  if (e.run.process !== null) fail("a run was recorded with a process: none is spawned yet");
  loop.runs.set(e.round, { id: e.run.id, ...e.run.basis, spawned: false });
};

type RunEvent = Extract<LoopEvent, { _tag: "LoopCheckSpawned" | "LoopCheckSettled" }>;

/** The run a process or a settlement names: recorded for that Round and not yet over. */
const recorded = (loop: RefLoop, e: RunEvent) => {
  const run = loop.runs.get(e.round);

  return run === undefined || run.id !== e.runId ? fail("a run record names no run") : run;
};

const checkSpawned = (loop: RefLoop, e: RunEvent) => {
  const run = recorded(loop, e);

  if (run.spawned) fail("a run's process was recorded twice");
  run.spawned = true;
};

/** A settlement ends a run in any Loop status: an ended Loop's run is settled too. */
const checkSettled = (loop: RefLoop, e: Extract<LoopEvent, { _tag: "LoopCheckSettled" }>) => {
  if (recorded(loop, e).spawned === (e.outcome === "unspawned"))
    fail("a settlement was not of the run as recorded");
  loop.runs.delete(e.round);
};

const checked = (ref: Reference, loop: RefLoop, e: Extract<LoopEvent, { _tag: "LoopChecked" }>) => {
  waiting(ref, loop, e.round);

  if (!sameIds(ref, loop, e.basis.attempts)) fail("a reading was of Attempts not the Round's");

  const ran = LoopReading.match(e.reading, {
    Checks: () => true,
    Command: (r) => r.exitCode !== null,
    Count: (r) => r.count !== null,
  });

  if (Predicate.isTagged(e.reading, "Command") && ran && referenceRun(ref, loop) !== e.runId)
    fail("a command reading was not of a run recorded on its Round as it stands");

  if (e.runId !== null && loop.runs.get(e.round)?.head !== e.basis.head)
    fail("a command reading was of another head than its run started on");

  if (e.met && !ran) fail("a check that did not run met its condition");

  // The reading that names a run is its end; a run no reading named waits for its settlement.
  if (e.runId !== null) loop.runs.delete(e.round);
  loop.verdicts.set(e.round, e.met ? "met" : ran ? "unmet" : "unrun");
};

const stopped = (loop: RefLoop, e: Extract<LoopEvent, { _tag: "LoopStopped" }>) => {
  const verdict = loop.verdicts.get(e.round);

  if (loop.status !== "running" || e.round !== loop.round) fail("a Loop stopped out of turn");

  if (e.cause === "cap" && (verdict !== "unmet" || loop.round < loop.cap))
    fail("a Loop stopped at its cap without an unmet check on its last Round");

  if (e.cause === "check" && verdict !== "unrun") fail("a Loop stopped on a check that ran");
  loop.status = e.cause === "cap" ? "capped" : "unchecked";
};

const roundStarted = (loop: RefLoop, e: Extract<LoopEvent, { _tag: "LoopRoundStarted" }>) => {
  if (
    loop.status !== "running" ||
    e.round !== loop.round + 1 ||
    e.round > loop.cap ||
    loop.verdicts.get(loop.round) !== "unmet"
  )
    fail("a Round started without an unmet check under the cap");
  loop.round = e.round;
};

const capRaised = (
  ref: Reference,
  loop: RefLoop,
  e: Extract<LoopEvent, { _tag: "LoopCapRaised" }>
) => {
  if (e.cap <= loop.cap || loop.status === "exited" || loop.status === "ended")
    fail("a cap was not raised, or was raised on a closed Loop");
  loop.cap = e.cap;
  const task = ref.tasks.get(e.taskId);

  if (task !== undefined) task.cap = e.cap;

  if (loop.status === "capped") loop.status = "running";

  if (loop.status === "running") loop.handedUp = false;
};

const WORST_FIRST = ["critical", "high", "medium", "low"] as const;

/** Stricter: counts at least the Severities it did, allows no more, and is not the same bar. */
export const referenceTighter = (now: RefBar | null, next: RefBar) => {
  if (now === null) return false;
  const [from, to] = [now, next].map((bar) => WORST_FIRST.indexOf(bar.severity));

  return to! >= from! && next.atMost <= now.atMost && JSON.stringify(now) !== JSON.stringify(next);
};

const tightened = (
  ref: Reference,
  loop: RefLoop,
  e: Extract<LoopEvent, { _tag: "LoopTightened" }>
) => {
  if (!ExitCondition.guards.Count(e.until)) return fail("a Loop was tightened to no count");
  const bar = { severity: e.until.of.severity, atMost: e.until.atMost };

  if (loop.status === "exited" || loop.status === "ended") fail("a closed Loop was tightened");

  if (!referenceTighter(loop.bar, bar)) fail("a Loop's exit condition was loosened");
  loop.bar = bar;
  const task = ref.tasks.get(e.taskId);

  if (task !== undefined) task.bar = bar;
};

const exited = (loop: RefLoop, e: Extract<LoopEvent, { _tag: "LoopExited" }>) => {
  if (loop.status !== "running" || loop.verdicts.get(e.round) !== "met")
    fail("a Loop exited without a met check");
  loop.status = "exited";
};

const rechecked = (loop: RefLoop, e: Extract<LoopEvent, { _tag: "LoopRecheckRequested" }>) => {
  if (loop.status !== "unchecked") fail("a recheck was asked of a Loop whose check ran");

  if (loop.runs.has(e.round)) fail("a recheck was taken beside a run nobody settled");
  loop.status = "running";
  loop.handedUp = false;
  loop.verdicts.delete(e.round);
};

const ended = (loop: RefLoop) => {
  if (loop.status !== "running" && !STOPPED.has(loop.status)) fail("a closed Loop ended");
  loop.status = "ended";
  loop.handedUp = false;
};

const handedUp = (loop: RefLoop) => {
  if (!STOPPED.has(loop.status) || loop.handedUp) fail("a Loop was handed up while running");
  loop.handedUp = true;
};

export const foldReferenceLoop = (ref: Reference, e: LoopEvent) => {
  const found = ref.loops.get(e.taskId);

  if (found === undefined) return fail("a Loop event names no Loop");
  const loop = found;

  Match.value(e).pipe(
    Match.tagsExhaustive({
      LoopChecked: (event) => checked(ref, loop, event),
      LoopCheckStarted: (event) => checkStarted(ref, loop, event),
      LoopCheckSpawned: (event) => checkSpawned(loop, event),
      LoopCheckSettled: (event) => checkSettled(loop, event),
      LoopRoundStarted: (event) => roundStarted(loop, event),
      LoopExited: (event) => exited(loop, event),
      LoopStopped: (event) => stopped(loop, event),
      LoopCapRaised: (event) => capRaised(ref, loop, event),
      LoopTightened: (event) => tightened(ref, loop, event),
      LoopRecheckRequested: (event) => rechecked(loop, event),
      LoopEnded: () => ended(loop),
      LoopHandedUp: () => handedUp(loop),
    })
  );
};
