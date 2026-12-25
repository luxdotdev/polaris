/**
 * A write approval's Deny, shared by every view of it: the reason field open or not and its draft,
 * so Deny from the inbox, a notification or ⌘⇧D opens the card's field instead of denying blind.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

interface DenyState {
  readonly open: boolean;
  readonly draft: string;
  /** Bumped by each ask from elsewhere, so the shown card focuses its field again. */
  readonly asked: number;
}

const CLOSED: DenyState = { open: false, draft: "", asked: 0 };

export const denyStore = createStore<Readonly<Record<string, DenyState>>>(() => ({}));

const patch = (requestId: string, change: (state: DenyState) => DenyState) =>
  denyStore.setState((s) => ({ [requestId]: change(s[requestId] ?? CLOSED) }));

export const useDeny = (requestId: string): DenyState =>
  useStore(denyStore, (s) => s[requestId] ?? CLOSED);

export const openDeny = (requestId: string) => patch(requestId, (s) => ({ ...s, open: true }));

export const closeDeny = (requestId: string) => patch(requestId, (s) => ({ ...s, open: false }));

export const setDenyDraft = (requestId: string, draft: string) =>
  patch(requestId, (s) => ({ ...s, draft }));

/** Deny asked outside the card: its field opens and takes focus wherever the card shows. */
export const askDenyReason = (requestId: string) =>
  patch(requestId, (s) => ({ ...s, open: true, asked: s.asked + 1 }));

/** The request was answered (here or elsewhere): its field closes and its draft goes. */
export const forgetDeny = (requestId: string) =>
  denyStore.setState((s) => {
    if (!(requestId in s)) return s;
    const { [requestId]: _gone, ...rest } = s;

    return rest;
  }, true);

/** How many views of each request's card are mounted. */
const views = new Map<string, number>();

/** Whether a card of the request is mounted, so it forgets what it holds itself. */
export const isDenyShown = (requestId: string) => views.has(requestId);

/** While a card of the request shows: once none does, its field and draft go too (V-386). */
export const useDenyLifetime = (requestId: string) =>
  useEffect(() => {
    views.set(requestId, (views.get(requestId) ?? 0) + 1);

    return () => {
      const left = (views.get(requestId) ?? 1) - 1;

      if (left > 0) {
        views.set(requestId, left);

        return;
      }

      views.delete(requestId);
      // A view mounted again in the same task (a moved row, StrictMode) keeps the draft.
      setTimeout(() => {
        if (!views.has(requestId)) forgetDeny(requestId);
      }, 0);
    };
  }, [requestId]);
