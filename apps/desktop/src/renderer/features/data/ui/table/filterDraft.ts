/**
 * Each Table tab's filter draft (03-2), kept outside the well so the one well element a tab switch
 * reuses never shows one tab's draft on another. A draft counts only over the filter it was typed on.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import { type DataSessionKey, dataSessionKey } from "../../model/store.ts";

interface Context {
  /** The applied filter the draft was typed over. */
  readonly applied: string;
  readonly draft: string;
}

const revert = ({ context }: { readonly context: Context }) => ({
  target: "clean" as const,
  context: { applied: context.applied, draft: context.applied },
});

const typed = ({
  event,
}: {
  readonly event: { readonly text: string; readonly applied: string };
}) => ({
  target: event.text.trim() === event.applied.trim() ? ("clean" as const) : ("pending" as const),
  context: { applied: event.applied, draft: event.text },
});

export const draftMachine = createMachine({
  id: "filterDraft",
  schemas: {
    context: types<Context>(),
    events: {
      /** The well's text changed, over the filter applied now. */
      type: types<{ readonly text: string; readonly applied: string }>(),
      /** Esc with no completion open. */
      revert: types<Record<string, never>>(),
    },
  },
  context: { applied: "", draft: "" },
  initial: "clean",
  states: {
    // A clean draft may still differ in spaces, so esc puts the applied filter back there too.
    clean: { on: { type: typed, revert } },
    pending: { on: { type: typed, revert } },
  },
});

export type DraftSnapshot = ReturnType<typeof draftMachine.resolveState>;

const drafts = createMachineStore(draftMachine);

export const draftKey = (at: DataSessionKey, tabId: string) =>
  `${dataSessionKey(at)}\u0000${tabId}`;

/** What the well shows over `applied`: the draft typed over it, else the applied filter itself. */
export const shownDraft = (snapshot: DraftSnapshot, applied: string) => {
  const text = snapshot.context.applied === applied ? snapshot.context.draft : applied;

  return { text, pending: text.trim() !== applied.trim() };
};

export const useDraft = (key: string, applied: string) =>
  shownDraft(
    useSyncExternalStore(drafts.subscribe, () => drafts.get(key)),
    applied
  );

export const draftOf = (key: string) => drafts.get(key);

export const typeDraft = (key: string, text: string, applied: string) =>
  drafts.send(key, { type: "type", text, applied });

export const revertDraft = (key: string) => drafts.send(key, { type: "revert" });

/** The tab's filter was applied or replaced (↵, a foreign key, Back): its draft goes. */
export const dropDraft = (key: string) => drafts.forget(key);

/** A test's teardown. */
export const clearDrafts = () => drafts.clear();
