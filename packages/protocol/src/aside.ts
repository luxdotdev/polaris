/**
 * Asides (CONTEXT.md: Aside; ADR 0125): a side conversation about one Agent Session, started
 * with `/btw`. A one-shot runner answers each question from the session's transcript, without
 * tools; no driver ever sends an Aside to the Harness. Asides are `Aside*` events in the
 * session's log, committed with no session-machine command: none changes a Turn, the Session
 * State or an approval. Capability `session.asides`: Clients that announced it get the events,
 * the session snapshot's `asides` and the live `AsideDelta` stream items.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { NotFound, Unsupported } from "./errors.ts";
import { HarnessKind } from "./harnesses.ts";
import { AsideEntryId, AsideId, SessionId, Timestamp } from "./ids.ts";
import { ModelId } from "./models.ts";

/** The Slash Command that asks in an Aside: `/btw <question>` (`PolarisAction` `aside`). */
export const ASIDE_SLASH_COMMAND = "btw";

const ASIDE_COMMAND = new RegExp(`^\\s*/${ASIDE_SLASH_COMMAND}(?:\\s+([\\s\\S]*))?$`, "i");

/**
 * The question of a prompt that is the Aside command, trimmed ("" for a bare `/btw`); null for
 * any other prompt. Any case, after leading whitespace; `/btwx` and a `/btw` mid-text are not it.
 */
export const asideQuestionOf = (text: string): string | null => {
  const match = ASIDE_COMMAND.exec(text);

  return match === null ? null : (match[1] ?? "").trim();
};

/** `answering` until the runner ends: with an answer, an error, or the user's Stop. */
export const AsideEntryStatus = Schema.Literals(["answering", "answered", "failed", "stopped"]);

export type AsideEntryStatus = typeof AsideEntryStatus.Type;

/** The Harness and Model that answer: the session's own, or the Suggested Reply fallback's. */
export class AsideAnswerer extends Schema.Class<AsideAnswerer>("AsideAnswerer")({
  harness: HarnessKind,
  /** Null for the Harness's default Model. */
  model: Schema.NullOr(ModelId),
}) {}

/** One question and its answer, as the Aside's events fold them. */
export class AsideEntry extends Schema.Class<AsideEntry>("AsideEntry")({
  id: AsideEntryId,
  question: Schema.String,
  /** The answer so far: empty while `answering` until the first `AsideDelta` is folded in. */
  answer: Schema.String,
  answeredBy: AsideAnswerer,
  status: AsideEntryStatus,
  /** Why it `failed`, for Clients to show; null otherwise. */
  error: Schema.NullOr(Schema.String),
  askedAt: Timestamp,
  /** When it stopped `answering`; null until then. */
  endedAt: Schema.NullOr(Timestamp),
}) {}

/**
 * An Aside of one Agent Session. A session has at most one open (`clearedAt` null); `aside.ask`
 * adds to it, or opens one. Cleared Asides stay in the log and the snapshot, readable.
 */
export class Aside extends Schema.Class<Aside>("Aside")({
  id: AsideId,
  sessionId: SessionId,
  openedAt: Timestamp,
  clearedAt: Schema.NullOr(Timestamp),
  /** Oldest first. */
  entries: Schema.Array(AsideEntry),
}) {}

/** The Aside events of the session's log (`events.ts`). */
export const asideEventFields = {
  /** `aside.ask`: a question for `asideId`, which this event opens when it isn't open yet. */
  AsideAsked: {
    sessionId: SessionId,
    asideId: AsideId,
    entryId: AsideEntryId,
    question: Schema.String,
    answeredBy: AsideAnswerer,
    askedAt: Timestamp,
  },
  /** The runner finished; `answer` is the whole text, replacing what `AsideDelta`s built. */
  AsideAnswered: {
    sessionId: SessionId,
    asideId: AsideId,
    entryId: AsideEntryId,
    answer: Schema.String,
    endedAt: Timestamp,
  },
  /** The runner failed or timed out; `answer` is any text it wrote first. */
  AsideFailed: {
    sessionId: SessionId,
    asideId: AsideId,
    entryId: AsideEntryId,
    answer: Schema.String,
    error: Schema.String,
    endedAt: Timestamp,
  },
  /** `aside.stop`, or the Daemon went away mid-answer; `answer` is the text so far. */
  AsideStopped: {
    sessionId: SessionId,
    asideId: AsideId,
    entryId: AsideEntryId,
    answer: Schema.String,
    endedAt: Timestamp,
  },
  /** `aside.clear`: the open Aside closes; the next `aside.ask` opens a new one. */
  AsideCleared: { sessionId: SessionId, asideId: AsideId, clearedAt: Timestamp },
};

/** The Aside events alone, for folding them (`foldAsideEvent`). */
export const AsideEvent = Schema.TaggedUnion(asideEventFields);

export type AsideEvent = typeof AsideEvent.Type;

type AsideChange = Partial<Pick<Aside, "clearedAt" | "entries">>;

const changed = (aside: Aside, change: AsideChange): Aside =>
  Aside.make({
    id: aside.id,
    sessionId: aside.sessionId,
    openedAt: aside.openedAt,
    clearedAt: change.clearedAt === undefined ? aside.clearedAt : change.clearedAt,
    entries: change.entries ?? aside.entries,
  });

const settled = (
  entry: AsideEntry,
  end: Pick<AsideEntry, "answer" | "status" | "error" | "endedAt">
): AsideEntry =>
  AsideEntry.make({
    id: entry.id,
    question: entry.question,
    answeredBy: entry.answeredBy,
    askedAt: entry.askedAt,
    answer: end.answer,
    status: end.status,
    error: end.error,
    endedAt: end.endedAt,
  });

const ended = (
  asides: ReadonlyArray<Aside>,
  event: { readonly asideId: AsideId; readonly entryId: AsideEntryId },
  end: Pick<AsideEntry, "answer" | "status" | "error" | "endedAt">
): ReadonlyArray<Aside> =>
  asides.map((aside) =>
    aside.id === event.asideId
      ? changed(aside, {
          entries: aside.entries.map((entry) =>
            entry.id === event.entryId ? settled(entry, end) : entry
          ),
        })
      : aside
  );

/** A session's Asides (oldest first) after `event`, as Clients and the Daemon fold them. */
export const foldAsideEvent = (
  asides: ReadonlyArray<Aside>,
  event: AsideEvent
): ReadonlyArray<Aside> =>
  AsideEvent.match(event, {
    AsideAsked: (e) => {
      const entry = AsideEntry.make({
        id: e.entryId,
        question: e.question,
        answer: "",
        answeredBy: e.answeredBy,
        status: "answering",
        error: null,
        askedAt: e.askedAt,
        endedAt: null,
      });

      return asides.some((aside) => aside.id === e.asideId)
        ? asides.map((aside) =>
            aside.id === e.asideId ? changed(aside, { entries: [...aside.entries, entry] }) : aside
          )
        : [
            ...asides,
            Aside.make({
              id: e.asideId,
              sessionId: e.sessionId,
              openedAt: e.askedAt,
              clearedAt: null,
              entries: [entry],
            }),
          ];
    },
    AsideAnswered: (e) =>
      ended(asides, e, { answer: e.answer, status: "answered", error: null, endedAt: e.endedAt }),
    AsideFailed: (e) =>
      ended(asides, e, { answer: e.answer, status: "failed", error: e.error, endedAt: e.endedAt }),
    AsideStopped: (e) =>
      ended(asides, e, { answer: e.answer, status: "stopped", error: null, endedAt: e.endedAt }),
    AsideCleared: (e) =>
      asides.map((aside) =>
        aside.id === e.asideId ? changed(aside, { clearedAt: e.clearedAt }) : aside
      ),
  });

/** The session's open Aside, if it has one. */
export const openAside = (asides: ReadonlyArray<Aside>): Aside | undefined =>
  asides.find((aside) => aside.clearedAt === null);

/**
 * An entry's answer with a live `AsideDelta` applied: its text replaces whatever sat from
 * `offset` on. A delta past the end leaves a gap, so it is dropped until a resend at 0 fills it.
 */
export const applyAsideDelta = (answer: string, offset: number, text: string): string =>
  offset > answer.length ? answer : answer.slice(0, offset) + text;

/** The composer text "Bring into session" fills in for an entry; the user edits and sends it. */
export const asideBringInText = (entry: Pick<AsideEntry, "question" | "answer">): string =>
  `From an aside:\n\nQ: ${entry.question.trim()}\n\nA: ${entry.answer.trim()}`;

/**
 * Why `aside.ask` was refused. `no-transcript`: the session has no Turn to answer from.
 * `no-runner`: neither its Harness nor a Suggested Reply fallback can answer.
 * `answering`: the open Aside's last question is still being answered.
 */
export class AsideRefused extends Schema.TaggedError<AsideRefused>()("AsideRefused", {
  reason: Schema.Literals(["no-transcript", "no-runner", "answering"]),
  message: Schema.String,
}) {}

/**
 * Asks `question` in the session's open Aside, opening one when there is none; it returns at
 * once with the ids, and the answer arrives on the session stream (`AsideDelta`, `Aside*` events).
 */
export const AskAside = Rpc.make("aside.ask", {
  payload: { sessionId: SessionId, question: Schema.NonEmptyString },
  success: Schema.Struct({ asideId: AsideId, entryId: AsideEntryId }),
  error: Schema.Union([Unsupported, NotFound, AsideRefused]),
});

/** Stops the answer to `entryId` (`AsideStopped`); a no-op once it has ended. */
export const StopAside = Rpc.make("aside.stop", {
  payload: { sessionId: SessionId, entryId: AsideEntryId },
  error: Schema.Union([Unsupported, NotFound]),
});

/** Clears the session's open Aside (`AsideCleared`), stopping an answer in progress first. */
export const ClearAside = Rpc.make("aside.clear", {
  payload: { sessionId: SessionId },
  error: Schema.Union([Unsupported, NotFound]),
});

export class AsideRpcs extends RpcGroup.make(AskAside, StopAside, ClearAside) {}
