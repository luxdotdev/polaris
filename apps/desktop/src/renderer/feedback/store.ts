/**
 * The Feedback dialog's state (ADR 0150, ENG-1674): whether it is open, what it opened with, the
 * draft, and the send in flight. The send lives here, not in the dialog, so closing and reopening
 * it while sending can't send twice or lose the draft. The crash prompt opens it with a signature.
 */
import type { CrashOrigin } from "@polaris/feedback";
import type { CrashSignature } from "@polaris/feedback/crashSignature";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { IpcError } from "../../shared/api.ts";
import type { FeedbackDraft, FeedbackSent } from "../../shared/feedbackContract.ts";

export interface FeedbackOpening {
  readonly crashSignature?: CrashSignature;
  readonly crashOrigin?: CrashOrigin;
  /** Text to start the textarea with; ignored when the person already has text kept. */
  readonly prefill?: string;
}

/** The draft a send took, to tell whether it is still the draft when the answer comes. */
interface Submission {
  readonly revision: number;
  readonly opening: FeedbackOpening;
}

interface FeedbackState {
  readonly open: boolean;
  readonly opening: FeedbackOpening;
  /** What the person wrote, kept across a close until it is sent. */
  readonly text: string;
  readonly includeDiagnostics: boolean;
  readonly anonymous: boolean;
  /** Bumped by every change to the draft. */
  readonly revision: number;
  /** The send in flight; the draft is locked until it answers. */
  readonly pending: Submission | null;
  readonly failure: IpcError | null;
}

const EMPTY_DRAFT = { text: "", includeDiagnostics: false, anonymous: false } as const;

export const feedbackStore = createStore<FeedbackState>(() => ({
  open: false,
  opening: {},
  ...EMPTY_DRAFT,
  revision: 0,
  pending: null,
  failure: null,
}));

/** Opens the Feedback dialog; the crash prompt passes the Crash Signature. */
export const openFeedback = (opening: FeedbackOpening = {}) =>
  feedbackStore.setState((s) => ({
    open: true,
    opening,
    text:
      s.pending === null && s.text === "" && opening.prefill !== undefined
        ? opening.prefill
        : s.text,
  }));

export const closeFeedback = () => feedbackStore.setState({ open: false });

/** Changes the draft, unless a send has it locked. */
const edit = (patch: Partial<Pick<FeedbackState, "text" | "includeDiagnostics" | "anonymous">>) =>
  feedbackStore.setState((s) => (s.pending === null ? { ...patch, revision: s.revision + 1 } : s));

export const setFeedbackText = (text: string) => edit({ text });

export const setIncludeDiagnostics = (includeDiagnostics: boolean) => edit({ includeDiagnostics });

export const setAnonymous = (anonymous: boolean) => edit({ anonymous });

/** After a send: nothing kept, nothing attached. */
export const clearFeedback = () =>
  feedbackStore.setState({
    open: false,
    opening: {},
    ...EMPTY_DRAFT,
    pending: null,
    failure: null,
  });

export type FeedbackAnswer =
  | { readonly ok: true; readonly value: FeedbackSent }
  | { readonly ok: false; readonly error: IpcError };

const NOT_SENT: IpcError = { code: "Unavailable", message: "Polaris couldn't send it" };

/**
 * Sends `draft` once. Success clears the draft only if it is still the one sent, and closes the
 * dialog only if it wasn't reopened for something else; `sent` runs either way.
 */
export const submitFeedback = async (
  draft: FeedbackDraft,
  request: (draft: FeedbackDraft) => Promise<FeedbackAnswer>,
  sent: (value: FeedbackSent) => void
): Promise<void> => {
  const before = feedbackStore.getState();

  if (before.pending !== null) return;
  const submission: Submission = { revision: before.revision, opening: before.opening };

  feedbackStore.setState({ pending: submission, failure: null });
  const answer = await request(draft).catch((): FeedbackAnswer => ({ ok: false, error: NOT_SENT }));

  if (!answer.ok) return feedbackStore.setState({ pending: null, failure: answer.error });

  feedbackStore.setState((s) => {
    const next: Partial<FeedbackState> = { pending: null, failure: null };

    if (s.revision === submission.revision) Object.assign(next, EMPTY_DRAFT);

    if (s.opening === submission.opening) Object.assign(next, { opening: {}, open: false });

    return next;
  });
  sent(answer.value);
};

export const useFeedback = <A>(pick: (s: FeedbackState) => A) => useStore(feedbackStore, pick);
