/**
 * The language pill's popover and the one action it runs (05-8, ADR 0145): closed, open, running
 * while open, running while closed. A reply counts only for the opening it was run in, and a note
 * it leaves names the pill kind it was about. Snapshots live outside the pill, per file.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { ActionId, PillKind } from "./model.ts";

export type PopoverNote =
  | { readonly tag: "failed"; readonly text: string; readonly kind: PillKind }
  | { readonly tag: "checked"; readonly kind: PillKind };

export interface PopoverContext {
  /** Rises on every opening, so a reply from an earlier one leaves no trace in this one. */
  readonly opening: number;
  /** The action in flight, the opening it was run in, and the kind it was run under. */
  readonly running: {
    readonly id: ActionId;
    readonly opening: number;
    readonly kind: PillKind;
  } | null;
  readonly note: PopoverNote | null;
}

const INITIAL: PopoverContext = { opening: 0, running: null, note: null };

/** Rows that hand off elsewhere (Trust, Show log, settings) close the popover once they ran. */
const closesOnSuccess = (id: ActionId) => id !== "restart" && id !== "check-again";

type Settled =
  | { readonly ok: true; readonly id: ActionId }
  | { readonly ok: false; readonly id: ActionId; readonly text: string };

const open = ({ context }: { readonly context: PopoverContext }) => ({
  context: { ...context, opening: context.opening + 1, note: null },
});

const settledOpen = ({
  context,
  event,
}: {
  readonly context: PopoverContext;
  readonly event: Settled;
}) => {
  const run = context.running;

  if (run === null) return undefined;
  const cleared = { ...context, running: null, note: null };

  // A reply from an earlier opening only ends the run.
  if (run.opening !== context.opening) return { target: "open" as const, context: cleared };

  if (!event.ok) {
    const note = { tag: "failed" as const, text: event.text, kind: run.kind };

    return { target: "open" as const, context: { ...cleared, note } };
  }

  if (closesOnSuccess(event.id)) return { target: "closed" as const, context: cleared };

  const note = event.id === "check-again" ? { tag: "checked" as const, kind: run.kind } : null;

  return { target: "open" as const, context: { ...cleared, note } };
};

const settledClosed = ({ context }: { readonly context: PopoverContext }) => ({
  target: "closed" as const,
  context: { ...context, running: null, note: null },
});

export const popoverMachine = createMachine({
  id: "languagePopover",
  schemas: {
    context: types<PopoverContext>(),
    events: {
      open: types<Record<string, never>>(),
      close: types<Record<string, never>>(),
      run: types<{ readonly id: ActionId; readonly kind: PillKind }>(),
      settled: types<Settled>(),
    },
  },
  context: INITIAL,
  initial: "closed",
  states: {
    closed: { on: { open: (args) => ({ target: "open", ...open(args) }) } },
    open: {
      on: {
        close: ({ context }) => ({ target: "closed", context: { ...context, note: null } }),
        run: ({ context, event }) => ({
          target: "running",
          context: {
            ...context,
            note: null,
            running: { id: event.id, opening: context.opening, kind: event.kind },
          },
        }),
      },
    },
    running: {
      on: {
        close: ({ context }) => ({ target: "closedRunning", context: { ...context, note: null } }),
        settled: settledOpen,
      },
    },
    closedRunning: {
      on: {
        open: (args) => ({ target: "running", ...open(args) }),
        settled: settledClosed,
      },
    },
  },
});

export type PopoverSnapshot = ReturnType<typeof popoverMachine.resolveState>;

export type PopoverNoteView = Data.TaggedEnum<{
  None: Record<never, never>;
  Failed: { readonly text: string };
  Checked: { readonly text: string };
}>;

export const PopoverNoteView = Data.taggedEnum<PopoverNoteView>();

const STILL_MISSING =
  "Still not found. Checked standard Host locations, including /opt/homebrew/bin, /usr/local/bin, /usr/bin and user tool directories.";

const CHECKED = "Checked again. Host language-tool facts are up to date.";

/** What the popover's view says beside the note: its kind, and the words it already shows. */
export interface NoteInput {
  readonly kind: PillKind;
  readonly why: string;
  readonly stderr: string | null;
}

/** A failure the view already says in its own words (`why` or stderr) isn't repeated. */
const repeats = (text: string, view: NoteInput) =>
  view.stderr === text ||
  view.why.includes(view.stderr === null ? text : text.replace(view.stderr, "").trim());

/** The one line under the popover's facts: shown only under the kind it was about. */
export const noteOf = (note: PopoverNote | null, view: NoteInput): PopoverNoteView => {
  if (note === null || note.kind !== view.kind) return PopoverNoteView.None();

  if (note.tag === "checked")
    return PopoverNoteView.Checked({
      text: view.kind === "prerequisite" ? STILL_MISSING : CHECKED,
    });

  return repeats(note.text, view)
    ? PopoverNoteView.None()
    : PopoverNoteView.Failed({ text: note.text });
};

const popovers = createMachineStore(popoverMachine);

export const sendPopover = (key: string, event: Parameters<typeof popovers.send>[1]) =>
  popovers.send(key, event);

export const useLanguagePopover = (key: string) =>
  useSyncExternalStore(popovers.subscribe, () => popovers.get(key));

/**
 * The pill went away (another tab, its tab closed): the popover closes, a running action carries
 * on closed, and a file with nothing left to do is forgotten, so coming back never reopens it.
 */
export const leaveLanguagePopover = (key: string) => {
  popovers.send(key, { type: "close" });
  popovers.forgetSettled(
    (k) => k === key,
    (s) => s.value === "closed"
  );
};

/** Test teardown. */
export const clearLanguagePopovers = () => popovers.clear();
