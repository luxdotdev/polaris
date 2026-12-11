/**
 * One diff tab's read as an XState pure decider (04-9): nothing yet, the early line diff while
 * tokens match, a diff or notice shown, or a read that failed with nothing to show. A failed
 * reread never replaces what is shown, and a read started again after a failure reads afresh;
 * the view adds the Host's Connection State (`diffViewOf`).
 */
import { createMachine, type SnapshotFrom, types } from "xstate";
import type { ComposedDiff } from "../data/compose.ts";

/** What a read settles to: a diff, or a calm notice. */
export type ReadDiff =
  | { readonly kind: "binary" }
  | { readonly kind: "too-large"; readonly size: number }
  | { readonly kind: "same" }
  | { readonly kind: "ready"; readonly key: string; readonly composed: ComposedDiff };

export type DiffState =
  | { readonly kind: "loading" }
  | { readonly kind: "away" }
  | { readonly kind: "error"; readonly message: string }
  | ReadDiff;

interface ReadContext {
  readonly diff: ReadDiff | null;
  readonly message: string | null;
}

export type ReadEvent =
  | { readonly type: "start" }
  | { readonly type: "early"; readonly diff: ReadDiff }
  | { readonly type: "loaded"; readonly diff: ReadDiff }
  | { readonly type: "failed"; readonly message: string };

/** The same content read again keeps the shown value, so Pierre doesn't redraw. */
const settle = (before: ReadDiff | null, after: ReadDiff): ReadDiff =>
  before?.kind === "ready" &&
  after.kind === "ready" &&
  before.key === after.key &&
  before.composed.mode === after.composed.mode &&
  before.composed.fallback === after.composed.fallback
    ? before
    : after;

const loaded = ({ context, event }: { context: ReadContext; event: { diff: ReadDiff } }) => ({
  target: "shown" as const,
  context: { diff: settle(context.diff, event.diff), message: null },
});

const early = ({ event }: { event: { diff: ReadDiff } }) => ({
  target: "early" as const,
  context: { diff: event.diff, message: null },
});

const failed = ({ event }: { event: { message: string } }) => ({
  target: "failed" as const,
  context: { diff: null, message: event.message },
});

/** A read starting again after one failed says it's reading, not the old failure. */
const restart = () => ({ target: "reading" as const, context: { diff: null, message: null } });

/** The token match failed after the line diff showed: it stays, saying it's by line. */
const earlyFailed = ({ context }: { context: ReadContext }) => ({
  target: "shown" as const,
  context: {
    diff:
      context.diff?.kind === "ready"
        ? { ...context.diff, composed: { ...context.diff.composed, fallback: "failed" as const } }
        : context.diff,
    message: null,
  },
});

export const diffReadMachine = createMachine({
  id: "diffRead",
  schemas: {
    context: types<ReadContext>(),
    events: {
      start: types<Record<string, never>>(),
      early: types<{ readonly diff: ReadDiff }>(),
      loaded: types<{ readonly diff: ReadDiff }>(),
      failed: types<{ readonly message: string }>(),
    },
  },
  context: { diff: null, message: null },
  initial: "reading",
  states: {
    reading: { on: { early, loaded, failed } },
    early: { on: { loaded, failed: earlyFailed } },
    shown: { on: { loaded } },
    failed: { on: { start: restart, early, loaded, failed } },
  },
});

export type DiffReadSnapshot = SnapshotFrom<typeof diffReadMachine>;

/** What the tab body shows: away only while there's nothing read to keep on screen. */
export const diffViewOf = (snapshot: DiffReadSnapshot, connected: boolean): DiffState => {
  const { diff, message } = snapshot.context;

  if (diff !== null) return diff;

  if (!connected) return { kind: "away" };

  return message === null ? { kind: "loading" } : { kind: "error", message };
};
