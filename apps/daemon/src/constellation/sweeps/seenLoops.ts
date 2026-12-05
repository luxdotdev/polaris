/**
 * A Constellation's Loops as a pair's worker may read them while its review Task runs
 * (ENG-1089): each keeps its Round and status and loses what its exit condition read.
 */
import {
  type Constellation,
  ConstellationEvent,
  type ExitCondition,
  Loop,
  LoopRound,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { PairingVisibility } from "./visibility.ts";

type Graph = Pick<Constellation, "id" | "workspaceId">;

const counted = (until: ExitCondition) => Predicate.isTagged(until, "Count");

/** A Round with its number and start, and nothing of its check: no reading, verdict or run. */
const heldRound = (round: LoopRound) =>
  new LoopRound({
    round: round.round,
    startedAt: round.startedAt,
    reading: null,
    met: null,
    checkedAt: null,
    run: null,
    after: null,
  });

/** A Loop without its readings, nor the Lead's or user's words about them. */
const heldLoop = (loop: Loop) =>
  new Loop({
    taskId: loop.taskId,
    until: loop.until,
    cap: loop.cap,
    round: loop.round,
    status: loop.status,
    rounds: loop.rounds.map(heldRound),
    endedBy: loop.endedBy,
    endedReason: null,
    handedUpAt: loop.handedUpAt,
    handedUpReason: null,
  });

/** Whether `loop`'s readings are held from the caller (`PairingVisibility.hidesLoopReadings`). */
export const loopReadingsHeld = (
  visibility: PairingVisibility,
  graph: Graph,
  loop: Pick<Loop, "until">
) => visibility.hidesLoopReadings(graph, counted(loop.until));

/** The graph's Loops as the caller may read them; the same array when nothing is held. */
export const seenLoops = (
  visibility: PairingVisibility,
  graph: Pick<Constellation, "id" | "workspaceId" | "loops">
): Constellation["loops"] =>
  graph.loops.some((loop) => loopReadingsHeld(visibility, graph, loop))
    ? graph.loops.map((loop) => (loopReadingsHeld(visibility, graph, loop) ? heldLoop(loop) : loop))
    : graph.loops;

/**
 * A graph event as the caller may read it. A held Loop's check and its runs are not sent (null);
 * its end and its hand-up are, without the reason the Lead or the user gave.
 */
export const seenLoopEvent = (
  visibility: PairingVisibility,
  graph: Graph,
  event: ConstellationEvent
): ConstellationEvent | null =>
  Match.value(event).pipe(
    Match.tags({
      LoopChecked: (e): ConstellationEvent | null =>
        visibility.hidesLoopReadings(graph, Predicate.isTagged(e.reading, "Count")) ? null : e,
      // Only a command check has a run.
      LoopCheckStarted: (e): ConstellationEvent | null =>
        visibility.hidesLoopReadings(graph, false) ? null : e,
      LoopCheckSpawned: (e): ConstellationEvent | null =>
        visibility.hidesLoopReadings(graph, false) ? null : e,
      LoopCheckSettled: (e): ConstellationEvent | null =>
        visibility.hidesLoopReadings(graph, false) ? null : e,
      LoopEnded: (e): ConstellationEvent | null =>
        visibility.hidesLoopReadings(graph, false)
          ? ConstellationEvent.cases.LoopEnded.make({ ...e, reason: null })
          : e,
      LoopHandedUp: (e): ConstellationEvent | null =>
        visibility.hidesLoopReadings(graph, false)
          ? ConstellationEvent.cases.LoopHandedUp.make({ ...e, reason: null })
          : e,
    }),
    Match.orElse((e): ConstellationEvent | null => e)
  );
