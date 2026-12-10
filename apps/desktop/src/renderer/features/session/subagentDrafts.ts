/**
 * The Subagent tab composer's drafts, one per Host and Polaris Subagent session: switching in
 * the roster never carries a draft across, and an acknowledgement clears only the revision it sent.
 */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { uiKey } from "./state.ts";

export interface SubagentDraft {
  readonly text: string;
  /** Counts edits, so an acknowledgement clears only the revision it sent. */
  readonly revision: number;
  /** The revision on its way, until the Daemon answers; null when nothing is in flight. */
  readonly sending: number | null;
}

const EMPTY: SubagentDraft = { text: "", revision: 0, sending: null };

const drafts = createStore<Readonly<Record<string, SubagentDraft>>>(() => ({}));

const patch = (key: string, change: (draft: SubagentDraft) => SubagentDraft) =>
  drafts.setState((all) => ({ ...all, [key]: change(all[key] ?? EMPTY) }));

export const subagentDraftKey = uiKey;

export const useSubagentDraft = (key: string): SubagentDraft =>
  useStore(drafts, (all) => all[key] ?? EMPTY);

export const readSubagentDraft = (key: string): SubagentDraft => drafts.getState()[key] ?? EMPTY;

export const editSubagentDraft = (key: string, text: string) =>
  patch(key, (draft) => ({ ...draft, text, revision: draft.revision + 1 }));

/** Marks the current revision as sent; returns it, for `settleSubagentSend`. */
export const startSubagentSend = (key: string): number => {
  const { revision } = readSubagentDraft(key);

  patch(key, (draft) => ({ ...draft, sending: revision }));

  return revision;
};

/** The Daemon answered: on success the draft clears, unless it was edited since it was sent. */
export const settleSubagentSend = (key: string, sent: number, ok: boolean) =>
  patch(key, (draft) =>
    ok && draft.revision === sent
      ? { text: "", revision: draft.revision + 1, sending: null }
      : { ...draft, sending: null }
  );

/** Takes the draft whole, now: a steer moves it to the pane's outbox, which shows it until it lands. */
export const takeSubagentDraft = (key: string) =>
  patch(key, (draft) => ({ ...draft, text: "", revision: draft.revision + 1 }));

/** Puts a message back at the end of the draft (Edit on a steer that didn't land). */
export const restoreSubagentDraft = (key: string, text: string) =>
  patch(key, (draft) => ({
    ...draft,
    text: draft.text.trim() === "" ? text : `${draft.text}\n${text}`,
    revision: draft.revision + 1,
  }));
