/**
 * Whether the Feedback dialog is open, and what it opened with (ADR 0145, ENG-1674). The crash
 * prompt opens it with a Crash Signature; ⇧⌘/ and the title bar's button open it empty.
 */
import type { CrashSignature } from "@polaris/feedback/crashSignature";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export interface FeedbackOpening {
  readonly crashSignature?: CrashSignature;
  /** Text to start the textarea with; ignored when the person already has text kept. */
  readonly prefill?: string;
}

interface FeedbackState {
  readonly open: boolean;
  readonly opening: FeedbackOpening;
  /** What the person wrote, kept across a close until it is sent. */
  readonly text: string;
}

export const feedbackStore = createStore<FeedbackState>(() => ({
  open: false,
  opening: {},
  text: "",
}));

/** Opens the Feedback dialog; D2's crash prompt passes the Crash Signature. */
export const openFeedback = (opening: FeedbackOpening = {}) =>
  feedbackStore.setState((s) => ({
    open: true,
    opening,
    text: s.text === "" && opening.prefill !== undefined ? opening.prefill : s.text,
  }));

export const closeFeedback = () => feedbackStore.setState({ open: false });

export const setFeedbackText = (text: string) => feedbackStore.setState({ text });

/** After a send: nothing kept, nothing attached. */
export const clearFeedback = () => feedbackStore.setState({ open: false, opening: {}, text: "" });

export const useFeedback = <A>(pick: (s: FeedbackState) => A) => useStore(feedbackStore, pick);
