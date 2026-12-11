/**
 * The composer's notice strip as `PendingRequests` draws it (20-2): which notices show, the '+n'
 * list's open state as a machine that closes once nothing is left to list, and a permission's
 * fold from its fit, its measured wrap and the text size.
 */
import type { ApprovalRequest, Subagent } from "@polaris/protocol";
import { createMachine, type EventFromLogic, types } from "xstate";
import type { SecretOutcome } from "./fold.ts";
import { noticesOf, type Strip, stripOf, type StripNotice } from "../composer/strip.ts";

const HANDLED = {};

/** '+n' opens every request; it closes on 'Less', or once the rest are answered. */
export const listMachine = createMachine({
  id: "noticeList",
  schemas: {
    events: {
      toggle: types<Record<string, never>>(),
      /** The requests beyond the oldest, as the strip counts them now. */
      requests: types<{ readonly more: number }>(),
    },
  },
  initial: "one",
  states: {
    one: { on: { toggle: { target: "all" }, requests: HANDLED } },
    all: {
      on: {
        toggle: { target: "one" },
        requests: ({ event }) => (event.more === 0 ? { target: "one" } : HANDLED),
      },
    },
  },
});

export type ListSnapshot = ReturnType<typeof listMachine.resolveState>;

export type ListEvent = EventFromLogic<typeof listMachine>;

/** A notice as drawn: Working carries when it started, so nothing reads that twice. */
export type ShownNotice =
  | Exclude<StripNotice, { readonly kind: "working" }>
  | { readonly kind: "working"; readonly queue: boolean; readonly since: string };

export interface StripView {
  readonly notices: ReadonlyArray<ShownNotice>;
  readonly settled: Strip["settled"];
  /** Every request is listed, in the scrolling list. */
  readonly opened: boolean;
  /** The '+n' toggle: the count beyond the oldest, or null when there's one or none. */
  readonly more: number | null;
}

export interface StripInput {
  readonly requests: ReadonlyArray<ApprovalRequest>;
  readonly workingSince: string | null;
  readonly queue: boolean;
  readonly harness: string;
  readonly subagents: ReadonlyArray<Subagent>;
  readonly settled: SecretOutcome | null;
  readonly list: ListSnapshot["value"];
}

export const stripViewOf = (input: StripInput): StripView | null => {
  const { workingSince: since } = input;
  const strip = stripOf({ ...input, working: since !== null });

  if (strip === null) return null;
  const opened = input.list === "all" && strip.more > 0;
  const shown = opened ? noticesOf(input.requests, input.harness, input.subagents) : [strip.notice];

  const notices = shown.flatMap((notice): ReadonlyArray<ShownNotice> => {
    if (notice === null) return [];

    if (notice.kind !== "working") return [notice];

    return since === null ? [] : [{ kind: "working", queue: notice.queue, since }];
  });

  return { notices, settled: strip.settled, opened, more: strip.more > 0 ? strip.more : null };
};

/**
 * A permission: Compact (one line, Approve beside it, a tap opens it), Opened (the user opened
 * it, a tap folds it), or Whole (it can't fit one line: no fold to offer).
 */
export type PermissionFold = "compact" | "opened" | "whole";

export const permissionFoldOf = (input: {
  readonly compact: boolean;
  /** The one-line detail was measured wrapping. */
  readonly wraps: boolean;
  /** The text size leaves room for the buttons beside the request. */
  readonly roomy: boolean;
  readonly open: boolean;
}): PermissionFold => {
  if (!input.compact || input.wraps || !input.roomy) return "whole";

  return input.open ? "opened" : "compact";
};
