/**
 * The hex viewer's footer (06-2): one machine for what it notes (a copy, its outcome, a bad
 * offset), cleared by any new selection, and one view from that note and the selection.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { useEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import { COPY_LIMIT, offsetLabel } from "./model.ts";

type CopyAs = "hex" | "text";

interface Context {
  /** The current copy; its outcome carries the copy it answers. */
  readonly attempt: number;
  readonly as: CopyAs;
}

const copy = ({
  event,
}: {
  readonly event: { readonly attempt: number; readonly as: CopyAs };
}) => ({
  target: "copying" as const,
  context: { attempt: event.attempt, as: event.as },
});

/** A selection moved, was extended or cleared: whatever the footer noted is no longer about it. */
const select = { target: "quiet" as const };

const badOffset = { target: "badOffset" as const };

const settled = { select, copy, badOffset };

export const hexNoteMachine = createMachine({
  id: "hexNote",
  schemas: {
    context: types<Context>(),
    events: {
      select: types<Record<string, never>>(),
      copy: types<{ readonly attempt: number; readonly as: CopyAs }>(),
      copied: types<{ readonly attempt: number }>(),
      copyFailed: types<{ readonly attempt: number }>(),
      badOffset: types<Record<string, never>>(),
    },
  },
  context: { attempt: 0, as: "hex" },
  initial: "quiet",
  states: {
    quiet: { on: settled },
    copying: {
      on: {
        select,
        badOffset,
        copied: ({ context, event }) =>
          event.attempt === context.attempt ? { target: "copied" } : undefined,
        copyFailed: ({ context, event }) =>
          event.attempt === context.attempt ? { target: "copyFailed" } : undefined,
      },
    },
    copied: { on: settled },
    copyFailed: { on: settled },
    badOffset: { on: settled },
  },
});

export type HexNoteSnapshot = ReturnType<typeof hexNoteMachine.resolveState>;

export type HexNote = HexNoteSnapshot["value"];

const notes = createMachineStore(hexNoteMachine);

let attempts = 0;

/** One viewer's note, kept outside it and dropped when it unmounts. */
export const useHexNote = (key: string) => {
  useEffect(() => () => notes.forget(key), [key]);

  const snapshot = useSyncExternalStore(notes.subscribe, () => notes.get(key));

  return {
    snapshot,
    select: () => notes.send(key, { type: "select" }),
    badOffset: () => notes.send(key, { type: "badOffset" }),
    /** Starts a copy; the outcome lands only while this copy is still the one shown. */
    copy: (as: CopyAs) => {
      const attempt = ++attempts;

      notes.send(key, { type: "copy", attempt, as });

      return {
        current: () =>
          notes.get(key).value === "copying" && notes.get(key).context.attempt === attempt,
        copied: () => notes.send(key, { type: "copied", attempt }),
        failed: () => notes.send(key, { type: "copyFailed", attempt }),
      };
    },
  };
};

/** A test's teardown. */
export const clearHexNotes = () => notes.clear();

export type Footer = Data.TaggedEnum<{
  Copying: Record<never, never>;
  Copied: { readonly as: CopyAs };
  CopyFailed: Record<never, never>;
  BadOffset: Record<never, never>;
  Nothing: Record<never, never>;
  Selection: { readonly count: number; readonly cursor: number; readonly overLimit: boolean };
}>;

export const Footer = Data.taggedEnum<Footer>();

export interface FooterInput {
  readonly note: HexNoteSnapshot;
  /** Bytes selected; 0 with nothing selected. */
  readonly count: number;
  readonly cursor: number;
}

export const footerOf = ({ note, count, cursor }: FooterInput): Footer => {
  switch (note.value) {
    case "copying":
      return Footer.Copying();
    case "copied":
      return Footer.Copied({ as: note.context.as });
    case "copyFailed":
      return Footer.CopyFailed();
    case "badOffset":
      return Footer.BadOffset();
    case "quiet":
      return count === 0
        ? Footer.Nothing()
        : Footer.Selection({ count, cursor, overLimit: count > COPY_LIMIT });
  }
};

export const footerText = (footer: Footer, size: number): string =>
  Footer.$match(footer, {
    Copying: () => "Copying…",
    Copied: ({ as }) => (as === "text" ? "Copied as UTF-8 text" : "Copied as hex"),
    CopyFailed: () => "Couldn't copy selection. Try again.",
    BadOffset: () => "Enter a byte offset within the file (decimal or 0x hex).",
    Nothing: () => "No bytes selected",
    Selection: ({ count, cursor, overLimit }) =>
      `${count.toLocaleString()} ${count === 1 ? "byte" : "bytes"} selected · 0x${offsetLabel(cursor, size)}${overLimit ? " · Copy up to 1 MiB at a time" : ""}`,
  });
