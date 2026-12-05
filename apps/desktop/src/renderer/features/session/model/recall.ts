/**
 * Messages still waiting to send that ↑ in an empty composer pulls back to edit (ENG-1134):
 * newest first, ahead of sent history. While one is held the composer edits it: sending
 * changes it, clearing the draft cancels it. A held follow-up isn't sent (`nextQueued`).
 * A steer is taken back from its Harness instead (`RecallSteer`, ENG-1136).
 */
import type { CommandId, TurnId } from "@polaris/protocol";
import type { Outgoing } from "./outbox.ts";
import { isViewer, type QueueViewer, type SessionQueuedTurn } from "./queue.ts";

/** One message ↑ can take back, by where it waits. */
export type Recallable =
  /** A follow-up in this Client's outbox, not sent yet. */
  | { readonly kind: "outbox"; readonly id: string; readonly text: string }
  /** The viewer's own Turn in a shared session's Host queue. */
  | { readonly kind: "queued-turn"; readonly id: TurnId; readonly text: string }
  /**
   * A steer the Daemon took that hasn't landed: ↑ asks its Harness for it back. `answer`:
   * `asking` until the Host answers, `taken-in` when the agent reads it anyway.
   */
  | {
      readonly kind: "steer";
      readonly id: string;
      readonly text: string;
      readonly commandId: CommandId;
      readonly answer: "asking" | "taken-in";
    };

/** A message that waits to send, which the composer edits or cancels in place. */
export type Waiting = Exclude<Recallable, { readonly kind: "steer" }>;

export interface RecallInput {
  readonly outbox: ReadonlyArray<Outgoing>;
  readonly queued: ReadonlyArray<SessionQueuedTurn>;
  readonly viewer: QueueViewer;
  /** The Host takes steers back (capability `session.recall-steer`). */
  readonly steers: boolean;
}

const fromOutbox = (e: Outgoing, steers: boolean): ReadonlyArray<Recallable> => {
  if (e.kind === "queued")
    return e.status === "waiting" && e.shell !== true
      ? [{ kind: "outbox", id: e.id, text: e.text }]
      : [];
  // SAFETY: an outbox steer's commandId is the CommandId `deliver` dispatched it with.
  const commandId = e.commandId as CommandId | undefined;

  return steers && e.status === "sent" && commandId !== undefined
    ? [{ kind: "steer", id: e.id, text: e.text, commandId, answer: "asking" }]
    : [];
};

/** What ↑ can take, newest first: waiting follow-ups and steers, then the viewer's queued Turns. */
export const recallables = (input: RecallInput): ReadonlyArray<Recallable> => [
  ...input.outbox.flatMap((e) => fromOutbox(e, input.steers)).reverse(),
  ...input.queued
    .filter((t) => isViewer(t.actor, input.viewer))
    .map((t): Recallable => ({ kind: "queued-turn", id: t.id, text: t.prompt }))
    .reverse(),
];

const same = (a: Recallable, b: Recallable) => a.kind === b.kind && a.id === b.id;

/** The held message as it waits now; null once it left (started, or cancelled elsewhere). */
export const stillWaiting = (
  held: Recallable,
  list: ReadonlyArray<Recallable>
): Recallable | null => list.find((r) => same(r, held)) ?? null;

/** What a draft does to the held message: sent, it edits it (unless unchanged); cleared, it cancels. */
export type RecallOutcome =
  | { readonly kind: "edit"; readonly target: Waiting; readonly text: string }
  | { readonly kind: "cancel"; readonly target: Waiting }
  | { readonly kind: "release"; readonly target: Waiting };

export const sendRecalled = (held: Waiting, draft: string): RecallOutcome => {
  if (draft.trim() === "") return { kind: "cancel", target: held };

  return draft === held.text
    ? { kind: "release", target: held }
    : { kind: "edit", target: held, text: draft };
};

/** The draft changed while a message is held: emptying it cancels the message. */
export const clearRecalled = (held: Waiting, draft: string): RecallOutcome | null =>
  draft.trim() === "" ? { kind: "cancel", target: held } : null;
