/**
 * A tool call's row (12-3): its mark and whether it is open, decided from its status and the
 * user's choice on every render, so a call that fails on screen opens on its error.
 */
import { Data } from "effect";
import type { ItemView } from "../model/items.ts";

type Status = Extract<ItemView, { kind: "tool" }>["status"];

export type ToolRow = Data.TaggedEnum<{
  /** Running: it can't open yet. */
  Running: Record<never, never>;
  Folded: Record<never, never>;
  Open: Record<never, never>;
}>;

export const ToolRow = Data.taggedEnum<ToolRow>();

export interface ToolRowInput {
  readonly status: Status;
  /** What the user chose with the disclosure; null when they haven't. */
  readonly choice: boolean | null;
}

/** A failed call opens on its error; the user's choice wins. */
export const toolRowOf = ({ status, choice }: ToolRowInput): ToolRow => {
  if (status === "running") return ToolRow.Running();

  return (choice ?? status === "failed") ? ToolRow.Open() : ToolRow.Folded();
};

export type ToolMark = Data.TaggedEnum<{
  Live: Record<never, never>;
  /** A Constellation tool that completed. */
  Polaris: Record<never, never>;
  Done: Record<never, never>;
  Failed: Record<never, never>;
  /** The user or a rule declined it: neutral, since nothing went wrong. */
  Declined: Record<never, never>;
}>;

export const ToolMark = Data.taggedEnum<ToolMark>();

export const toolMarkOf = (status: Status, polaris: boolean): ToolMark => {
  switch (status) {
    case "running":
      return ToolMark.Live();
    case "completed":
      return polaris ? ToolMark.Polaris() : ToolMark.Done();
    case "failed":
      return ToolMark.Failed();
    case "declined":
      return ToolMark.Declined();
  }
};
