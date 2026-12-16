/**
 * What the Lead's Intent shows for its focus (02-5): the Lead's own conversation, a worker, a
 * setup, a handover, or why it can't show the one asked for. One view, so each missing case
 * says what is missing and a focus set on another Constellation never lands on this one.
 */
import { Data } from "effect";
import type { Focus } from "../state.ts";
import type { SetupFact } from "./setup.ts";
import type { AttemptData, Handover, TaskData } from "./types.ts";

export interface FocusInput {
  readonly focus: Focus | null;
  /** The Constellation the Intent shows now. */
  readonly shownId: string;
  readonly task: TaskData | null;
  /** The Task's latest Attempt. */
  readonly attempt: AttemptData | null;
  /** A setup newer than `attempt`, running or failed (`currentSetup`). */
  readonly setup: SetupFact | null;
  /** The Attempt's Host as this Client knows it. */
  readonly workerHost: string | null;
  readonly handover: Handover | null;
}

export type FocusView = Data.TaggedEnum<{
  Lead: Record<never, never>;
  Setup: { readonly task: TaskData; readonly setup: SetupFact };
  Worker: { readonly task: TaskData; readonly attempt: AttemptData; readonly workerHost: string };
  NotInGraph: { readonly taskId: string };
  NotStarted: { readonly taskId: string };
  HostUnknown: { readonly taskId: string };
  Handover: { readonly handover: Handover };
  HandoverMissing: Record<never, never>;
}>;

export const FocusView = Data.taggedEnum<FocusView>();

const taskView = (taskId: string, input: FocusInput): FocusView => {
  const { task, setup, attempt, workerHost } = input;

  if (task === null) return FocusView.NotInGraph({ taskId });

  if (setup !== null) return FocusView.Setup({ task, setup });

  if (attempt === null) return FocusView.NotStarted({ taskId });

  return workerHost === null
    ? FocusView.HostUnknown({ taskId })
    : FocusView.Worker({ task, attempt, workerHost });
};

/**
 * The focus as it applies to the Constellation shown: null when it was set on another of this
 * Lead's Constellations (it waits for that one). With none shown yet, it waits as it is.
 */
export const focusOnShown = (focus: Focus | null, shownId: string | null): Focus | null =>
  focus === null || shownId === null || (focus.constellationId ?? shownId) === shownId
    ? focus
    : null;

/** The row key (`task:B1`, `handover:3`) of the focus on the Constellation shown, else null. */
export const focusedRowKey = (focus: Focus | null, shownId: string | null): string | null => {
  const shown = focusOnShown(focus, shownId);

  if (shown === null) return null;

  return shown.kind === "task" ? `task:${shown.taskId}` : `handover:${shown.revision}`;
};

/** The Task focused on the Constellation shown, else null. */
export const focusedTaskId = (focus: Focus | null, shownId: string | null): string | null => {
  const shown = focusOnShown(focus, shownId);

  return shown?.kind === "task" ? shown.taskId : null;
};

export const focusViewOf = (input: FocusInput): FocusView => {
  const focus = focusOnShown(input.focus, input.shownId);

  if (focus === null) return FocusView.Lead();

  if (focus.kind === "handover")
    return input.handover === null
      ? FocusView.HandoverMissing()
      : FocusView.Handover({ handover: input.handover });

  return taskView(focus.taskId, input);
};

/** The line a focus that can't be shown reads, before "back to the lead". */
export const missingLine = (view: FocusView): string | null =>
  FocusView.$match(view, {
    NotInGraph: ({ taskId }) => `${taskId} isn't in this constellation`,
    NotStarted: () => "No worker has started this task yet",
    HostUnknown: ({ taskId }) => `${taskId}'s worker runs on a host this app isn't connected to`,
    HandoverMissing: () => "This handover isn't in the constellation's record",
    Lead: () => null,
    Setup: () => null,
    Worker: () => null,
    Handover: () => null,
  });
