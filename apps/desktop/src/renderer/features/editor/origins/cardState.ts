/** What the Origins card shows and the effects that open and close it (cardTooltip.tsx, lifecycle.ts). */
import { StateEffect } from "@codemirror/state";
import type { BlameCommit } from "@polaris/protocol";
import type { EditorFile } from "../api.ts";
import type { Lookup } from "./data.ts";

export interface CardSpec {
  /** The end of the cursor's line, where the annotation starts. */
  readonly pos: number;
  readonly file: EditorFile;
  readonly line: number;
  readonly commit: BlameCommit | null;
  /** The file's path in the commit, from blame (before a later rename). */
  readonly path: string;
  readonly root: string;
  readonly lookup: Lookup | null;
  readonly focus: boolean;
}

export const openCard = StateEffect.define<CardSpec>();

export const closeCard = StateEffect.define<null>();
