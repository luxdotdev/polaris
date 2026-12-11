/**
 * The rename field's flow (05-2) as an XState statechart used as a pure decider: editing, asking
 * the language server, nothing to rename, then handed on or cancelled. Only the answer to the
 * current ask counts, and nothing counts once the field is cancelled.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { LanguageQueries } from "../lsp/queries.ts";
import { closeRename, type RenameField } from "./store.ts";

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

/** One field's key: a field opened again at the same place starts afresh. */
export const renameKey = (field: RenameField) => JSON.stringify(field);

const finish = (key: string) => {
  lookups.get(key)?.abort();
  lookups.delete(key);
  renames.forget(key);
  closeRename();
};

export const useRenamePhase = (key: string): RenamePhase =>
  useSyncExternalStore(renames.subscribe, () => renames.get(key).value);

export const editRename = (key: string) => {
  if (renames.send(key, { type: "edit" })) lookups.get(key)?.abort();
};

/** Esc, a blur outside an ask, or ↵ with nothing to ask: true when the field closed. */
export const cancelRename = (key: string, how: "cancel" | "blur" = "cancel") => {
  if (!renames.send(key, { type: how })) return false;
  finish(key);

  return true;
};

/** ↵: asks once, and hands on the first runnable answer only if this ask is still current. */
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

  const rows = await queries.lookup(file, "rename", name, controller.signal).catch(() => []);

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
