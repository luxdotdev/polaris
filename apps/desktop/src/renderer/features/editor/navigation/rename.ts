/**
 * The rename field's flow (05-2) as an XState statechart used as a pure decider: editing, asking
 * the language server, nothing to rename, then handed on or cancelled. Only the answer to the
 * current ask counts, and nothing counts once the field is cancelled.
 */
import { createMachineStore, settle } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { LanguageQueries } from "../lsp/queries.ts";
import { closeRename, navigationStore, type RenameField } from "./store.ts";

interface Context {
  /** The current ask; an answer carries the ask it answers. */
  readonly attempt: number;
}

const ask = ({ event }: { readonly event: { readonly attempt: number } }) => ({
  target: "asking" as const,
  context: { attempt: event.attempt },
});

const cancel = { target: "cancelled" as const };

export const renameMachine = createMachine({
  id: "rename",
  schemas: {
    context: types<Context>(),
    events: {
      /** The name changed. */
      edit: types<Record<string, never>>(),
      /** ↵ with a new name. */
      submit: types<{ readonly attempt: number }>(),
      answer: types<{ readonly attempt: number; readonly runnable: boolean }>(),
      /** Esc, or ↵ with nothing to ask. */
      cancel: types<Record<string, never>>(),
      blur: types<Record<string, never>>(),
    },
  },
  context: { attempt: 0 },
  initial: "editing",
  states: {
    editing: { on: { submit: ask, cancel, blur: cancel } },
    asking: {
      on: {
        // A new name drops the ask; its answer was for the old one.
        edit: { target: "editing" },
        answer: ({ context, event }) => {
          if (event.attempt !== context.attempt) return undefined;

          return { target: event.runnable ? "handedOn" : "none" };
        },
        cancel,
      },
    },
    none: { on: { edit: { target: "editing" }, submit: ask, cancel, blur: cancel } },
    handedOn: { type: "final" },
    cancelled: { type: "final" },
  },
});

export type RenameSnapshot = ReturnType<typeof renameMachine.resolveState>;

export type RenamePhase = RenameSnapshot["value"];

const renames = createMachineStore(renameMachine);

const lookups = new Map<string, AbortController>();

let attempts = 0;

/** One field's key: each opening of the field is its own, even at the same place. */
export const renameKey = (field: RenameField) => `rename:${field.id}`;

const isOpen = (key: string) => {
  const field = navigationStore.getState().rename;

  return field !== null && renameKey(field) === key;
};

/** The field unmounted or was replaced: its ask is aborted and any answer to it is dropped. */
export const dropRename = (key: string) => {
  lookups.get(key)?.abort();
  lookups.delete(key);
  renames.forget(key);
};

const finish = (key: string) => {
  dropRename(key);

  if (isOpen(key)) closeRename();
};

// A field replaced or closed by anyone drops its rename, mounted or not.
navigationStore.subscribe((state, previous) => {
  if (previous.rename !== null && state.rename?.id !== previous.rename.id)
    dropRename(renameKey(previous.rename));
});

export const useRenamePhase = (key: string): RenamePhase =>
  useSyncExternalStore(renames.subscribe, () => renames.get(key).value);

export const editRename = (key: string) => {
  if (!renames.send(key, { type: "edit" })) return;
  lookups.get(key)?.abort();
  lookups.delete(key);
};

/** Esc, a blur outside an ask, or ↵ with nothing to ask: true when the field closed. */
export const cancelRename = (key: string, how: "cancel" | "blur" = "cancel") => {
  if (!renames.send(key, { type: how })) return false;
  finish(key);

  return true;
};

/** ↵: asks once, and runs the first runnable answer only while this field is open and asking. */
export const submitRename = async (
  key: string,
  file: string,
  name: string,
  queries: Pick<LanguageQueries, "lookup">,
  onClosed: () => void
) => {
  const attempt = ++attempts;

  if (!renames.send(key, { type: "submit", attempt })) return;
  const controller = new AbortController();
  lookups.set(key, controller);

  const rows = await settle(
    () => queries.lookup(file, "rename", name, controller.signal),
    () => []
  );

  if (controller.signal.aborted || !isOpen(key)) return;
  lookups.delete(key);
  const runnable = rows.filter((row) => row.run !== undefined);

  if (!renames.send(key, { type: "answer", attempt, runnable: runnable.length > 0 })) return;

  if (renames.get(key).value !== "handedOn") return;
  finish(key);
  onClosed();
  runnable[0]?.run?.();
};

/** A test's teardown. */
export const clearRenames = () => {
  for (const controller of lookups.values()) controller.abort();
  lookups.clear();
  renames.clear();
};
