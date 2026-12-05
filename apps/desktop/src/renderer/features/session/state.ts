/**
 * The session view's own UI state, per Agent Session: which Turns are open
 * (`model/conversation.ts`), which Turn Output shows, and the composer's draft. It outlives the
 * view, so switching back to a session paints it as it was left.
 */
import type { DraftStatus } from "@polaris/client/continuity";
import type { AttachmentId } from "@polaris/protocol";
import type { QuestionProgress } from "@polaris/ui";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { type Folds, noFolds } from "./model/conversation.ts";
import type { Outgoing } from "./model/outbox.ts";
import type { Recallable } from "./model/recall.ts";

export interface StagedAttachment {
  readonly id: AttachmentId;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  /** Where the Host staged it, and an image's size: what a pending message previews from. */
  readonly hostPath: string;
  readonly width: number | null;
  readonly height: number | null;
  /** Set on the files of an element picked in the Browser: they show as one chip (ENG-618). */
  readonly pick?: PickedElement;
}

export interface PickedElement {
  /** Shared by the pick's screenshot and its note. */
  readonly key: string;
  readonly selector: string;
  readonly url: string;
  readonly html: string;
}

export interface SessionUi {
  readonly folds: Folds;
  /** The Turn whose diff Output shows; null shows the whole Agent Session's. */
  readonly diffTurnId: string | null;
  /** A file the Changes list scrolls to once it lists it (the rail's file rows); then null. */
  readonly revealPath: string | null;
  /** The Subagent Output's Subagent tab shows; null shows Changes (or a Lead's tab). */
  readonly subagentId: string | null;
  /** The Subagent ↓'s list previews in Output over whatever it showed; null when none. */
  readonly subagentPreview: string | null;
  /** The Subagent tab follows the newest running Subagent (the list's follow mode, kept). */
  readonly subagentFollow: boolean;
  /** The Subagent tab opens at the report (a finished card's Report) until it scrolls there. */
  readonly subagentReport: boolean;
  readonly draft: string;
  readonly docsPrefill: { readonly title: string; readonly prompt: string } | null;
  readonly docsNotice: string | null;
  /** Whether the Host holds the draft (continuity); null until a write or a Host draft. */
  readonly draftStatus: DraftStatus | null;
  readonly attachments: ReadonlyArray<StagedAttachment>;
  /** Steers and queued follow-ups (⌘↵) not in the conversation yet (`model/outbox.ts`). */
  readonly outbox: ReadonlyArray<Outgoing<StagedAttachment>>;
  /** The waiting message ↑ took into the draft to edit (`model/recall.ts`); null when none. */
  readonly recall: Recallable | null;
  /** The open question card's progress, shared with the composer, which answers its question. */
  readonly question: { readonly requestId: string; readonly progress: QuestionProgress } | null;
  /** The Turn whose fan-out suggestion the user closed (ENG-1138); null when none. */
  readonly fanOutDismissed: string | null;
}

const EMPTY: SessionUi = {
  folds: noFolds,
  diffTurnId: null,
  revealPath: null,
  subagentId: null,
  subagentPreview: null,
  subagentFollow: false,
  subagentReport: false,
  draft: "",
  docsPrefill: null,
  docsNotice: null,
  draftStatus: null,
  attachments: [],
  outbox: [],
  recall: null,
  question: null,
  fanOutDismissed: null,
};

type UiState = Readonly<Record<string, SessionUi>>;

const store = createStore<UiState>(() => ({}));

export const uiKey = (hostKey: string, sessionId: string) => `${hostKey}\u0000${sessionId}`;

export const useSessionUi = (key: string): SessionUi => useStore(store, (s) => s[key] ?? EMPTY);

/** The session's UI state now, for handlers that must not read a stale render. */
export const readSessionUi = (key: string): SessionUi => store.getState()[key] ?? EMPTY;

export const patchSessionUi = (key: string, patch: (ui: SessionUi) => Partial<SessionUi>) =>
  store.setState((s) => {
    const current = s[key] ?? EMPTY;

    return { ...s, [key]: { ...current, ...patch(current) } };
  });

/** The user opens or folds one Turn; it stays that way whatever arrives after it. */
export const setTurnOpen = (key: string, turnId: string, open: boolean) =>
  patchSessionUi(key, ({ folds }) => ({
    folds: { ...folds, chosen: new Map(folds.chosen).set(turnId, open) },
  }));

/** Marks the latest Turn when the session is first shown: it and every later Turn start open. */
export const holdOpenFrom = (key: string, turnId: string) =>
  patchSessionUi(key, ({ folds }) =>
    folds.openFrom === null ? { folds: { ...folds, openFrom: turnId } } : {}
  );

export const showTurnDiff = (key: string, turnId: string | null) =>
  patchSessionUi(key, () => ({ diffTurnId: turnId }));

/** Shows the whole session's Changes scrolled to `path`; null once the list has scrolled. */
export const revealFile = (key: string, path: string | null) =>
  patchSessionUi(key, () =>
    path === null ? { revealPath: null } : { revealPath: path, diffTurnId: null }
  );

/** Shows a Subagent's tab, or Changes with null; anything but follow mode itself stops following. */
export const showSubagent = (key: string, subagentId: string | null, follow = false) =>
  patchSessionUi(key, () => ({
    subagentId,
    subagentFollow: subagentId !== null && follow,
    subagentReport: false,
  }));

/** Shows a finished Subagent's tab scrolled to its report. */
export const showSubagentReport = (key: string, subagentId: string) =>
  patchSessionUi(key, () => ({ subagentId, subagentFollow: false, subagentReport: true }));

/** The tab has scrolled to the report: it scrolls freely from here. */
export const reportShown = (key: string) => patchSessionUi(key, () => ({ subagentReport: false }));

/** Output previews this Subagent while ↓'s list is open; null puts back what it showed. */
export const previewSubagent = (key: string, subagentId: string | null) =>
  patchSessionUi(key, () => ({ subagentPreview: subagentId }));

/** Change one outbox entry; a no-op once it's gone. */
export const patchOutgoing = (
  key: string,
  id: string,
  patch: (entry: Outgoing<StagedAttachment>) => Partial<Outgoing<StagedAttachment>>
) =>
  patchSessionUi(key, ({ outbox }) => ({
    outbox: outbox.map((e) => (e.id === id ? { ...e, ...patch(e) } : e)),
  }));

export const dropOutgoing = (key: string, id: string) =>
  patchSessionUi(key, ({ outbox }) => ({ outbox: outbox.filter((e) => e.id !== id) }));

/** Changes a session's composer draft from outside the view (⌘L in the editor adds a source). */
export const updateDraft = (
  hostKey: string,
  sessionId: string,
  update: (draft: string) => string
) => patchSessionUi(uiKey(hostKey, sessionId), ({ draft }) => ({ draft: update(draft) }));

/** Calls `listener` with each session whose draft changed, by its `uiKey`. */
export const onDraftChange = (listener: (key: string, draft: string) => void) =>
  store.subscribe((next, prev) => {
    for (const [key, ui] of Object.entries(next))
      if (ui.draft !== (prev[key]?.draft ?? "")) listener(key, ui.draft);
  });

/** The question card's progress for this request; null before the user answered any of it. */
export const questionProgress = (ui: SessionUi, requestId: string): QuestionProgress | null =>
  ui.question?.requestId === requestId ? ui.question.progress : null;

export const setQuestionProgress = (key: string, requestId: string, progress: QuestionProgress) =>
  patchSessionUi(key, () => ({ question: { requestId, progress } }));
