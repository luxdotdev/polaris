/**
 * Explicit view state (`viewOf`, ADR 0145) for a Constellation Task row's second line and its
 * action buttons: one pure function over every input so the row never drops Retry/Start in
 * one-line lists, never stacks two button groups, and never renders an empty second line.
 */
import { Data } from "effect";
import type { Attention, TaskRow } from "../model/index.ts";

export type SetupKind = "none" | "running" | "failed";

export type AttentionKind = "none" | "stalled" | "handed" | "other";

export interface SecondLineInput {
  readonly hasLine: boolean;
  readonly hasBlocks: boolean;
  readonly setup: SetupKind;
  readonly attention: AttentionKind;
  readonly promoted: boolean;
  readonly lead: boolean;
  readonly actions: boolean;
}

export type TaskSecondLine = Data.TaggedEnum<{
  None: Record<never, never>;
  LineOnly: Record<never, never>;
  SetupFailed: Record<never, never>;
  Stalled: Record<never, never>;
  HandedClaim: Record<never, never>;
  PausedClaim: Record<never, never>;
}>;

export const TaskSecondLine = Data.taggedEnum<TaskSecondLine>();

export const attentionKindOf = (attention: Attention | null): AttentionKind => {
  if (attention === null) return "none";

  if (attention.kind === "stalled" || attention.kind === "handed") return attention.kind;

  return "other";
};

export const setupKindOf = (setup: TaskRow["setup"]): SetupKind => {
  if (setup === null) return "none";

  return setup.failed ? "failed" : "running";
};

export const secondLineInputOf = (
  row: Pick<TaskRow, "line" | "blocks" | "setup" | "look" | "promoted">,
  lead: boolean,
  actions: boolean
): SecondLineInput => ({
  hasLine: row.line !== null,
  hasBlocks: row.blocks.length > 0,
  setup: setupKindOf(row.setup),
  attention: attentionKindOf(row.look.attention),
  promoted: row.promoted,
  lead,
  actions,
});

const fallbackLine = (input: Pick<SecondLineInput, "hasLine" | "hasBlocks">): TaskSecondLine =>
  input.hasLine || input.hasBlocks ? TaskSecondLine.LineOnly() : TaskSecondLine.None();

/**
 * Decides a Task row's second line and its one button group from every input at once:
 * setup failure > setup running > stalled > promoted Claim (handed > paused) > content only > none.
 */
export const secondLineOf = (input: SecondLineInput): TaskSecondLine => {
  if (!input.actions || !input.lead) return fallbackLine(input);

  if (input.setup === "failed") return TaskSecondLine.SetupFailed();

  if (input.setup === "running") return fallbackLine(input);

  if (input.attention === "stalled") return TaskSecondLine.Stalled();

  if (input.promoted)
    return input.attention === "handed"
      ? TaskSecondLine.HandedClaim()
      : TaskSecondLine.PausedClaim();

  return fallbackLine(input);
};
