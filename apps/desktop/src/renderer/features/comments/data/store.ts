/**
 * Comment state in the renderer, per Review subject: the open composer, the pull request's
 * detail as the diff's thread rows read it, and an Agent Session's draft feedback batch
 * (kept in `localStorage` until sent, bounded to the latest 30 sessions).
 */
import type { RiskFindingId } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { PullDetailView, PullRef } from "../../../../shared/github.ts";
import { type DiffSelection, surfaceOf, updateSurface } from "../../review/surface.ts";
import { selectionStepOf, SelectionStep } from "../model/composer.ts";
import { type DraftEvent, draftMachine } from "../model/draft.ts";
import { type DraftBatch, emptyBatch, type SentComment } from "../model/feedback.ts";
import type { LineThread } from "../model/session.ts";

/** Where the composer opens: a line range and the code it quotes. */
export interface ComposerAnchor {
  readonly path: string;
  readonly side: "new" | "old";
  readonly start: number;
  readonly end: number;
  readonly code: string;
  /** The Turn the lines are in, when the diff knows it ("serve.ts:7 · turn 24"). */
  readonly turn?: number | null;
}

export interface ComposerState {
  readonly anchor: ComposerAnchor;
  readonly text: string;
  /** The finding it answers ("Comment on this", or "Link a finding"). */
  readonly findingId: RiskFindingId | null;
  /** Moving an outdated draft here: the comment to delete once the new one is added. */
  readonly moving: string | null;
  readonly busy: boolean;
  readonly error: string | null;
}

export interface PullComments {
  readonly pull: PullRef;
  readonly pullId: string;
  /** The checkout's head: new threads are written on the commit the diff shows. */
  readonly commitOid: string | null;
  readonly detail: PullDetailView | null;
  /** GitHub answered, with the detail or a failure (the Reviewer then runs without the PR text). */
  readonly settled: boolean;
}

export interface SessionComments {
  readonly hostKey: string;
  readonly sessionId: string;
  readonly nextTurn: number;
  /** Comments already sent, each with its Turn ("sent with turn 25"). */
  readonly sent: ReadonlyArray<SentComment>;
  /** The session's line Comments (ADR 0113), as threads in the diff. */
  readonly threads?: ReadonlyArray<LineThread>;
  /** Is or was shared: a draft can be posted as a Comment on the latest Turn. */
  readonly shared?: boolean;
  readonly latestTurnId?: string | null;
}

export interface CommentsState {
  readonly pulls: Readonly<Record<string, PullComments>>;
  readonly sessions: Readonly<Record<string, SessionComments>>;
  readonly batches: Readonly<Record<string, DraftBatch>>;
  /** The pending review's summary as drafted (Submit review, Conversation's "Add to review"). */
  readonly summaries: Readonly<Record<string, string>>;
}

const KEY = "polaris.review.feedback.v1";

const MAX_BATCHES = 30;

const LineRange = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
  side: Schema.Literals(["new", "old"]),
});

const Stored = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      message: Schema.String,
      comments: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          path: Schema.String,
          lines: LineRange,
          code: Schema.String,
          note: Schema.String,
          findingId: Schema.NullOr(Schema.String),
        })
      ),
    })
  )
);

const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const readBatches = (): Record<string, DraftBatch> => {
  try {
    const raw = storage()?.getItem(KEY) ?? null;

    if (raw === null) return {};

    // SAFETY: finding ids are branded strings; stored ones came from the Host's summaries.
    return Option.getOrElse(Schema.decodeUnknownOption(Stored)(raw), () => ({})) as Record<
      string,
      DraftBatch
    >;
  } catch {
    return {};
  }
};

const writeBatches = (batches: Readonly<Record<string, DraftBatch>>) => {
  const kept = Object.entries(batches)
    .filter(([, b]) => b.comments.length > 0 || b.message.trim() !== "")
    .slice(-MAX_BATCHES);

  try {
    storage()?.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or off: the drafts last for this launch.
  }
};

export const commentsStore = createStore<CommentsState>(() => ({
  pulls: {},
  sessions: {},
  batches: readBatches(),
  summaries: {},
}));

export const useComments = <A>(select: (state: CommentsState) => A): A =>
  useStore(commentsStore, select);

/** What the composer carries besides its text. */
interface ComposerExtra {
  readonly findingId: RiskFindingId | null;
  readonly moving: string | null;
}

const composers = createMachineStore(
  draftMachine<ComposerAnchor, ComposerExtra>({ findingId: null, moving: null })
);

type ComposerSnapshot = ReturnType<typeof composers.get>;

/** One view object per snapshot, so a hook reading it sees the same value until it changes. */
const views = new WeakMap<ComposerSnapshot, ComposerState>();

const composerView = (snapshot: ComposerSnapshot): ComposerState | undefined => {
  const { anchor, text, extra, error } = snapshot.context;

  if (snapshot.value === "closed" || anchor === null) return undefined;
  const cached = views.get(snapshot);

  if (cached !== undefined) return cached;
  const view = { anchor, text, ...extra, busy: snapshot.value === "sending", error };

  views.set(snapshot, view);

  return view;
};

export const composerOf = (subjectKey: string) => composerView(composers.get(subjectKey));

export const useComposer = (subjectKey: string): ComposerState | undefined =>
  useSyncExternalStore(composers.subscribe, () => composerView(composers.get(subjectKey)));

/** Steps the composer's machine; false when it ignored the event (while it sends). */
export const stepComposer = (
  subjectKey: string,
  event: DraftEvent<ComposerAnchor, ComposerExtra>
) => composers.send(subjectKey, event);

/** Typing, Suggest change and the linked finding; ignored while it sends. */
export const patchComposer = (
  subjectKey: string,
  patch: { readonly text?: string } & Partial<ComposerExtra>
) => {
  const { text, ...extra } = patch;

  return composers.send(subjectKey, { type: "edit", text, extra: given(extra) });
};

/** Only the extras given: one left out keeps its value. */
const given = (extra: {
  readonly [K in keyof ComposerExtra]?: ComposerExtra[K] | undefined;
}): Partial<ComposerExtra> => {
  const kept: { -readonly [K in keyof ComposerExtra]?: ComposerExtra[K] } = {};

  if (extra.findingId !== undefined) kept.findingId = extra.findingId;

  if (extra.moving !== undefined) kept.moving = extra.moving;

  return kept;
};

const anchorKey = (a: Pick<ComposerAnchor, "path" | "side" | "start" | "end">) =>
  `${a.path}\u0000${a.side}\u0000${a.start}\u0000${a.end}`;

/** The diff tints the composer's lines from the selection: keep it on the composer's anchor. */
const tint = (subjectKey: string) => {
  const anchor = composerOf(subjectKey)?.anchor;
  const selection = surfaceOf(subjectKey).selection;

  if (anchor !== undefined && (selection === null || anchorKey(selection) !== anchorKey(anchor)))
    updateSurface(subjectKey, { selection: { ...anchor, turn: anchor.turn ?? null } });
};

/**
 * Opens the composer at `anchor`. Without a seed an open composer moves there with its text;
 * a seed replaces it ("Comment on this"). While it sends it stays where it is.
 */
export const openComposer = (
  subjectKey: string,
  anchor: ComposerAnchor,
  seed: {
    readonly text?: string;
    readonly findingId?: RiskFindingId | null;
    readonly moving?: string | null;
  } = {}
) => {
  const { text, findingId, moving } = seed;
  const bare = text === undefined && findingId === undefined && moving === undefined;

  composers.send(subjectKey, {
    type: "open",
    anchor,
    seed: bare ? undefined : { text, extra: given({ findingId, moving }) },
  });
  tint(subjectKey);
};

/** The diff's selection changed: the one place that decides what it does to the composer. */
export const followSelection = (subjectKey: string, selection: DiffSelection | null) => {
  const snapshot = composers.get(subjectKey);
  const anchor = snapshot.context.anchor;
  const same = selection !== null && anchor !== null && anchorKey(anchor) === anchorKey(selection);

  const step = selectionStepOf({
    phase: snapshot.value,
    empty: snapshot.context.text.trim() === "",
    selection: selection === null ? "none" : same ? "same" : "other",
  });

  SelectionStep.$match(step, {
    Nothing: () => undefined,
    Open: () => selection !== null && openComposer(subjectKey, selection),
    Close: () => composers.send(subjectKey, { type: "close" }),
    Retint: () => tint(subjectKey),
  });
};

/** A test's teardown. */
export const clearComposers = () => composers.clear();

export const setPullComments = (subjectKey: string, pull: PullComments) =>
  commentsStore.setState((s) => ({ pulls: { ...s.pulls, [subjectKey]: pull } }));

export const setSessionComments = (subjectKey: string, session: SessionComments) =>
  commentsStore.setState((s) => ({ sessions: { ...s.sessions, [subjectKey]: session } }));

export const batchOf = (subjectKey: string): DraftBatch =>
  commentsStore.getState().batches[subjectKey] ?? emptyBatch;

export const setBatch = (subjectKey: string, batch: DraftBatch) => {
  commentsStore.setState((s) => {
    const batches = { ...s.batches };

    delete batches[subjectKey];

    // Re-inserted last, so the newest batches are the ones kept.
    if (batch.comments.length > 0 || batch.message !== "") batches[subjectKey] = batch;

    return { batches };
  });
  writeBatches(commentsStore.getState().batches);
};

export const summaryOf = (subjectKey: string) =>
  commentsStore.getState().summaries[subjectKey] ?? "";

export const setSummary = (subjectKey: string, text: string) =>
  commentsStore.setState((s) => ({ summaries: { ...s.summaries, [subjectKey]: text } }));
