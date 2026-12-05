/**
 * The Loop fold on the Client (ADR 0122): each Loop's Rounds, readings and status from its
 * events, as the Daemon's `constellation/loop/fold.ts` folds them. Pure.
 */
import type { ConstellationEvent, LoopStatus } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ConstellationData, LoopData, LoopRoundData, TaskData } from "../types.ts";

type Plainly<T> = { readonly [K in keyof T]: T[K] };

const LOOP_TAGS = [
  "LoopChecked",
  "LoopCheckStarted",
  "LoopCheckSpawned",
  "LoopCheckSettled",
  "LoopRoundStarted",
  "LoopExited",
  "LoopStopped",
  "LoopCapRaised",
  "LoopRecheckRequested",
  "LoopEnded",
  "LoopHandedUp",
] as const;

export type LoopEvent = Extract<
  Plainly<ConstellationEvent>,
  { readonly _tag: (typeof LOOP_TAGS)[number] }
>;

type Input = "NextRound" | "Exit" | "Cap" | "Uncheck" | "RaiseCap" | "Recheck" | "End" | "HandUp";

/** The Loop machine's transitions (`engine/loop.ts`); a missing input leaves the status. */
const NEXT: Readonly<Record<LoopStatus, Partial<Record<Input, LoopStatus>>>> = {
  running: {
    NextRound: "running",
    Exit: "exited",
    Cap: "capped",
    Uncheck: "unchecked",
    RaiseCap: "running",
    End: "ended",
  },
  capped: { RaiseCap: "running", End: "ended", HandUp: "capped" },
  unchecked: { Recheck: "running", RaiseCap: "unchecked", End: "ended", HandUp: "unchecked" },
  exited: {},
  ended: {},
};

const openRound = (round: number, at: string): LoopRoundData => ({
  round,
  startedAt: at,
  reading: null,
  met: null,
  checkedAt: null,
  run: null,
  after: null,
});

const loopsOf = (c: ConstellationData): ReadonlyArray<LoopData> => c.loops ?? [];

/** One Loop per Task that declares one; a newly declared Loop opens Round 1. */
export const syncLoops = (c: ConstellationData, at: string): ConstellationData => {
  const current = loopsOf(c);

  const declared = c.tasks.filter((t): t is TaskData & { loop: NonNullable<TaskData["loop"]> } =>
    Boolean(t.loop)
  );

  if (declared.length === 0 && current.length === 0) return c;

  const loops = declared.map((task): LoopData => {
    const loop = current.find((l) => l.taskId === task.id);

    return loop === undefined
      ? {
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
        }
      : { ...loop, until: task.loop.until, cap: task.loop.cap };
  });

  return { ...c, loops };
};

const inputOf = (event: LoopEvent): Input | null =>
  Match.value(event).pipe(
    Match.tags({
      LoopRoundStarted: (): Input => "NextRound",
      LoopExited: (): Input => "Exit",
      LoopStopped: (e): Input => (e.cause === "cap" ? "Cap" : "Uncheck"),
      LoopCapRaised: (): Input => "RaiseCap",
      LoopRecheckRequested: (): Input => "Recheck",
      LoopEnded: (): Input => "End",
      LoopHandedUp: (): Input => "HandUp",
    }),
    Match.orElse(() => null)
  );

const patchRound = (loop: LoopData, round: number, patch: Partial<LoopRoundData>) =>
  loop.rounds.map((r) => (r.round === round ? Object.assign({}, r, patch) : r));

/** Drops the run `runId` of `round` (or patches it); another run is left as it is. */
const patchRun = (
  loop: LoopData,
  round: number,
  runId: string,
  patch: Partial<NonNullable<LoopRoundData["run"]>> | null
) => {
  const run = loop.rounds.find((r) => r.round === round)?.run;

  return run == null || run.id !== runId
    ? loop.rounds
    : patchRound(loop, round, { run: patch === null ? null : { ...run, ...patch } });
};

const applied = (loop: LoopData, event: LoopEvent): Partial<LoopData> =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      LoopChecked: (e) => {
        const run = loop.rounds.find((r) => r.round === e.round)?.run ?? null;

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
      LoopCheckSpawned: (e) => ({
        rounds: patchRun(loop, e.round, e.runId, { process: e.process }),
      }),
      LoopCheckSettled: (e) => ({ rounds: patchRun(loop, e.round, e.runId, null) }),
      LoopRoundStarted: (e) => ({
        round: e.round,
        rounds: [...loop.rounds.filter((r) => r.round !== e.round), openRound(e.round, e.at)],
      }),
      LoopExited: () => ({}),
      LoopStopped: () => ({}),
      LoopCapRaised: (e) => ({ cap: e.cap }),
      LoopRecheckRequested: (e) => ({
        rounds: patchRound(loop, e.round, { reading: null, met: null, checkedAt: null }),
      }),
      LoopEnded: (e) => ({ endedBy: e.by, endedReason: e.reason ?? null }),
      LoopHandedUp: (e) => ({ handedUpAt: e.at, handedUpReason: e.reason ?? null }),
    })
  );

/** A raised cap is the Task's own definition from then on. */
const raised = (tasks: ReadonlyArray<TaskData>, event: LoopEvent) =>
  !Predicate.isTagged(event, "LoopCapRaised")
    ? tasks
    : tasks.map((t) =>
        t.id === event.taskId && t.loop != null
          ? { ...t, loop: { until: t.loop.until, cap: event.cap } }
          : t
      );

/** Folds one Loop event into its graph; an event for an unknown Loop changes nothing. */
export const foldLoop = (c: ConstellationData, event: LoopEvent): ConstellationData => {
  const loop = loopsOf(c).find((l) => l.taskId === event.taskId);

  if (loop === undefined) return c;
  const input = inputOf(event);
  const status = input === null ? loop.status : (NEXT[loop.status][input] ?? loop.status);
  // A hand-up belongs to the stop it was made in: leaving that stop clears it.
  const waiting = status === "capped" || status === "unchecked";

  const next: LoopData = {
    ...loop,
    handedUpAt: waiting ? loop.handedUpAt : null,
    handedUpReason: waiting ? loop.handedUpReason : null,
    ...applied(loop, event),
    status,
  };

  return {
    ...c,
    tasks: raised(c.tasks, event),
    loops: loopsOf(c).map((l) => (l.taskId === loop.taskId ? next : l)),
  };
};
