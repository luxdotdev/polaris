/**
 * Space on a Task row previews its worker (DESIGN.md, Worker preview): which row the key means,
 * and what the card shows. Pure.
 */
import { Data } from "effect";
import type { SessionModel } from "../../../store/sessionModel.ts";
import type { LatestMessage, LiveWellView } from "../../session/index.ts";
import type { RailRow } from "./rail.ts";
import type { TaskRow } from "./task.ts";

/** The Task row Space acts on: the one under the pointer, else the selected one. */
export const peekTarget = (
  rows: ReadonlyArray<RailRow>,
  hovered: string | null,
  selected: string | null
): string | null => {
  const isTask = (key: string | null) =>
    key !== null && rows.some((row) => row.key === key && row.kind === "task");

  if (isTask(hovered)) return hovered;

  return isTask(selected) ? selected : null;
};

/** What the card's body shows. */
export type PeekBody = Data.TaggedEnum<{
  /** No worker yet: the Task's own brief. A Gate never has one. */
  Brief: { readonly text: string; readonly gate: boolean };
  /** The worker's Host isn't known to this app, so its session can't be read. */
  NoHost: Record<never, never>;
  /** Its session is on the way. */
  Opening: Record<never, never>;
  Worker: { readonly message: LatestMessage | null; readonly well: LiveWellView | null };
}>;

export const PeekBody = Data.taggedEnum<PeekBody>();

export interface PeekInput {
  readonly row: Pick<TaskRow, "task" | "attempt">;
  readonly workerHost: string | null;
  readonly model: SessionModel | undefined;
  readonly message: LatestMessage | null;
  readonly well: LiveWellView | null;
}

/** What a session held before still shows while its feed catches up. */
export const peekBodyOf = (input: PeekInput): PeekBody => {
  const { row, workerHost, model, message, well } = input;

  if (row.attempt === null)
    return PeekBody.Brief({ text: row.task.brief.trim(), gate: row.task.kind === "gate" });

  if (workerHost === null) return PeekBody.NoHost();

  if (model === undefined || (!model.synchronized && message === null && well === null))
    return PeekBody.Opening();

  return PeekBody.Worker({ message, well });
};

/** "Codex · gpt-6.2-sol · attempt 2 · context 41%" */
export const peekStatus = (
  row: Pick<TaskRow, "actor" | "attempt" | "attemptNumber">,
  contextPercent: number | null
): string =>
  [
    row.actor,
    row.attempt === null ? null : `attempt ${row.attemptNumber}`,
    contextPercent === null ? null : `context ${contextPercent}%`,
  ]
    .filter((part) => part !== null && part !== "")
    .join(" · ");
