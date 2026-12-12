/**
 * Review of a worker session (spec §7; DESIGN.md, Constellation (DAG) → From Review; Paper C4):
 * its header caption, which action leads, and a send-back reason from the feedback batch.
 */
import type { Attempt } from "@polaris/protocol";
import { Data, Match } from "effect";
import type { Plain } from "../../../store/plain.ts";
import { type DraftBatch, draftPlace } from "../../comments/model/feedback.ts";

const at = (head: string | undefined) => (head === undefined ? "" : ` at ${head}`);

/** A Claim in review: approved by the user, handed up to them, or the Lead's to decide. */
const reviewState = (attempt: Plain<Attempt>, head: string | undefined) => {
  if (attempt.approvedByUserAt != null) return `claim${at(head)} approved by you · the lead merges`;

  if (attempt.handedUpAt != null) return `claim${at(head)} handed to you`;

  return `claim in review${at(head)}`;
};

/** An amended Claim (a new head on the same Attempt) says which head it replaced. */
const reviewWords = (attempt: Plain<Attempt>, head: string | undefined) =>
  attempt.previousClaimHead == null
    ? reviewState(attempt, head)
    : `${reviewState(attempt, head)} · amended from ${attempt.previousClaimHead.slice(0, 7)}`;

/** "worker of Constellations v1 lead · claim in review at 3f9c2e1". */
/** `slotHost`: the Host the working Attempt waits on for a worker slot, if it does. */
export const workerCaption = (
  attempt: Plain<Attempt>,
  leadName: string,
  slotHost: string | null = null
) => {
  const head = attempt.claim?.head.slice(0, 7);

  const state = Match.value(attempt.state).pipe(
    Match.when(
      "blocked",
      () =>
        `blocked${attempt.blockedOn.length === 0 ? " awaiting the lead" : ` by ${attempt.blockedOn.join(", ")}`}: ${attempt.blockedReason}`
    ),
    Match.when("review", () => reviewWords(attempt, head)),
    Match.when("working", () =>
      slotHost === null ? "working on its task" : `waiting for a slot on ${slotHost}`
    ),
    Match.when("accepted", () =>
      attempt.mergedHead == null ? "accepted" : `accepted at ${attempt.mergedHead.slice(0, 7)}`
    ),
    Match.when("rejected", () => "sent back"),
    Match.when("failed", () => "failed"),
    Match.when("lost", () => "lost"),
    Match.exhaustive
  );

  return `worker of ${leadName} · ${state}`;
};

export type WorkerActionKind = "review" | "settled" | "working";

/** A Claim in review gets Approve and its menu; otherwise the header says why there is none. */
export const workerActionKind = (attempt: Plain<Attempt>): WorkerActionKind =>
  Match.value(attempt.state).pipe(
    Match.when("review", (): WorkerActionKind => "review"),
    Match.when("working", (): WorkerActionKind => "working"),
    Match.when("blocked", (): WorkerActionKind => "working"),
    Match.orElse((): WorkerActionKind => "settled")
  );

/** The feedback batch as one send-back reason: the message, then each comment at its place. */
export const sendBackReason = (batch: DraftBatch): string | null => {
  const message = batch.message.trim();

  const comments = batch.comments.map((c) =>
    [`${draftPlace(c)}: ${c.note}`, c.code === "" ? null : indent(c.code)]
      .filter((part) => part !== null)
      .join("\n")
  );

  const parts = [message === "" ? null : message, ...comments].filter((p) => p !== null);

  return parts.length === 0 ? null : parts.join("\n\n");
};

const indent = (code: string) =>
  code
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

/** What the header's Approve says: approvable, approved for the head shown, or held by an amendment. */
export type ApproveWord = "approve" | "approved" | "amended";

export type WorkerActionView = Data.TaggedEnum<{
  Working: Record<never, never>;
  Settled: Record<never, never>;
  /** A Claim in review, but the Lead's Host (where reviews go) isn't listed. */
  NoLead: Record<never, never>;
  Review: {
    readonly approve: ApproveWord;
    /** A review of this Attempt is in flight or just taken, from here, the row or the card. */
    readonly locked: boolean;
    /** A newer head than the one read here: its banner leads, Accept waits for it. */
    readonly amended: boolean;
  };
}>;

export const WorkerActionView = Data.taggedEnum<WorkerActionView>();

export interface WorkerActionInput {
  readonly kind: WorkerActionKind;
  readonly leadKnown: boolean;
  /** The Attempt's review store: idle-ish, submitting, or settled (taken, not yet folded). */
  readonly review: "open" | "submitting" | "settled";
  /** Approved by the user, live or as the store took it, for the head shown live. */
  readonly approved: boolean;
  readonly amended: boolean;
}

const approveWord = (input: WorkerActionInput): ApproveWord => {
  if (input.amended) return "amended";

  return input.approved ? "approved" : "approve";
};

/** The review store's state, as the header needs it. */
export const reviewPhase = (value: string): WorkerActionInput["review"] => {
  if (value === "submitting") return "submitting";

  return value === "settled" ? "settled" : "open";
};

export const workerActionViewOf = (input: WorkerActionInput): WorkerActionView =>
  Match.value(input.kind).pipe(
    Match.when("working", () => WorkerActionView.Working()),
    Match.when("settled", () => WorkerActionView.Settled()),
    Match.when("review", () =>
      input.leadKnown
        ? WorkerActionView.Review({
            approve: approveWord(input),
            locked: input.review !== "open",
            amended: input.amended,
          })
        : WorkerActionView.NoLead()
    ),
    Match.exhaustive
  );
