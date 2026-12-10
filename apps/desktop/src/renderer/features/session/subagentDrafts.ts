/**
 * The Subagent tab composer's drafts, one per Host and Polaris Subagent session: switching in
 * the roster never carries a draft across, and an acknowledgement clears only what it sent.
 */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { uiKey } from "./state.ts";

export interface SubagentDraft {
  readonly text: string;
  /** The text on its way, until the Daemon answers; null when nothing is in flight. */
  readonly sending: string | null;
}

const EMPTY: SubagentDraft = { text: "", sending: null };

const drafts = createStore<Readonly<Record<string, SubagentDraft>>>(() => ({}));

const patch = (key: string, change: (draft: SubagentDraft) => SubagentDraft) =>
  drafts.setState((all) => ({ ...all, [key]: change(all[key] ?? EMPTY) }));

export const subagentDraftKey = uiKey;

export const useSubagentDraft = (key: string): SubagentDraft =>
  useStore(drafts, (all) => all[key] ?? EMPTY);

export const readSubagentDraft = (key: string): SubagentDraft => drafts.getState()[key] ?? EMPTY;

export const editSubagentDraft = (key: string, text: string) =>
  patch(key, (draft) => ({ ...draft, text }));

export const startSubagentSend = (key: string, sent: string) =>
  patch(key, (draft) => ({ ...draft, sending: sent }));

/** What's left once `sent` landed: text typed after it stays; an edited draft stays whole. */
export const afterSent = (text: string, sent: string): string => {
  if (text === sent) return "";

  return text.startsWith(sent) ? text.slice(sent.length).replace(/^\s+/, "") : text;
};

/** The Daemon answered: on success only the sent text leaves the draft. */
export const settleSubagentSend = (key: string, sent: string, ok: boolean) =>
  patch(key, (draft) => ({ text: ok ? afterSent(draft.text, sent) : draft.text, sending: null }));
