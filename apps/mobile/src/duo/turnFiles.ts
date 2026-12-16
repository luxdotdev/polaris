/**
 * The focused Turn's diff as the context pane reads it (18-5): from the Turn, the Host and the
 * last read kept with the Turn it was for, so another Turn's diff or a read that never started
 * can't show under this one.
 */
import { Option } from "effect";
import type { TurnFiles } from "./contextRows.ts";

/** What a read of the diff was for: a new Turn, checkpoint, directory or repo is another read. */
export interface FilesInput {
  readonly turnId: string;
  readonly head: string | null;
  readonly cwd: string;
  readonly repo: string | null;
}

export interface TurnFilesInput {
  /** `none` until the Turn and the session's folder are both known: no read can start before. */
  readonly turn: "none" | "working" | "ended";
  /** The Host's live connection is there. */
  readonly live: boolean;
  /** The read for this Turn's input, if one landed. */
  readonly read: Option.Option<TurnFiles>;
}

export const turnFilesOf = ({ turn, live, read }: TurnFilesInput): TurnFiles => {
  if (turn === "working") return { kind: "working" };

  if (turn !== "none" && Option.isSome(read)) return read.value;

  return live ? { kind: "loading" } : { kind: "away" };
};
