/**
 * Whether the diff drew (09-6), as a pure decider: once files are synced the pane checks
 * after `DRAW_CHECK_MS`, sends them again once, and says so if still nothing drew. A draw
 * Pierre reports at any point (`rendered`) settles it, a false alarm included.
 */
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";

interface DrawContext {
  /** Bumped by Try again: a fresh CodeView mounts. */
  readonly attempt: number;
  /** The first check, or the one after the files were sent again. */
  readonly round: 1 | 2;
}

/** The files to draw and whether the pane is on screen (a Schema Diff may stand in for it). */
type Sync = { readonly count: number; readonly active: boolean };

/** A check's deadline: what Pierre holds now. `round` and `attempt` name the check it ends. */
type Deadline = {
  readonly round: 1 | 2;
  readonly attempt: number;
  readonly drawn: boolean;
  /** Pierre has an instance: without one, sending the files again does nothing. */
  readonly instance: boolean;
};

const HANDLED = {};

const check = (context: DrawContext) => ({
  target: "checking" as const,
  context: { ...context, round: 1 as const },
});

/** Hidden or emptied from anywhere; otherwise `stay` decides (a new batch never restarts a check). */
const synced =
  (stay: "check" | "keep") =>
  ({ context, event }: { readonly context: DrawContext; readonly event: Sync }) => {
    if (!event.active) return { target: "hidden" as const };

    if (event.count === 0) return { target: "idle" as const };

    return stay === "check" ? check(context) : HANDLED;
  };

const drew = { target: "drawn" as const };

export const drawMachine = createMachine({
  id: "drawCheck",
  schemas: {
    context: types<DrawContext>(),
    events: {
      sync: types<Sync>(),
      rendered: types<Record<string, never>>(),
      deadline: types<Deadline>(),
      retry: types<Record<string, never>>(),
    },
    emitted: { resend: types<Record<string, never>>() },
  },
  context: { attempt: 0, round: 1 },
  initial: "idle",
  states: {
    /** No files, or none synced yet. */
    idle: { on: { sync: synced("check") } },
    /** Hidden under a Schema Diff or Route timings: no check runs until it shows again. */
    hidden: { on: { sync: synced("check") } },
    checking: {
      on: {
        sync: synced("keep"),
        rendered: drew,
        deadline: ({ context, event }, enq) => {
          if (event.round !== context.round || event.attempt !== context.attempt) return HANDLED;

          if (event.drawn) return drew;

          if (context.round === 2 || !event.instance) return { target: "undrawn" as const };
          enq.emit({ type: "resend" });

          return { target: "checking" as const, context: { ...context, round: 2 as const } };
        },
      },
    },
    drawn: { on: { sync: synced("keep") } },
    /** Says so; a late draw clears it, and Try again mounts a fresh CodeView. */
    undrawn: {
      on: {
        sync: synced("keep"),
        rendered: drew,
        retry: ({ context }) => check({ ...context, attempt: context.attempt + 1 }),
      },
    },
  },
});

/** One per open Review; dropped when its diff pane unmounts. */
export const draws = createMachineStore(drawMachine);
