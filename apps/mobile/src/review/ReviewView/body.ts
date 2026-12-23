/**
 * What a Turn's Review shows (19-2): the diff as one state (working, loading, failed, empty or
 * files), and which file screen and sheet are over it, resolved against what is loaded now so a
 * reload or a re-review never leaves one pointing at something gone.
 */
import type { IntentGroup, OtherChanges, RiskFinding, RiskSummary } from "@polaris/protocol";
import { Data } from "effect";
import type { DiffFileInput } from "../diffRows.ts";
import type { TurnDiff } from "../turnDiff.ts";
import type { Loaded } from "../useReview.ts";
import { walkthroughLine } from "./walkthrough.ts";

type Files = ReadonlyArray<DiffFileInput>;

export type DiffView = Data.TaggedEnum<{
  /** The Turn is still working: there's no diff yet. */
  Working: Record<never, never>;
  Loading: Record<never, never>;
  Failed: { readonly message: string };
  Empty: { readonly others: OtherChanges | null };
  Files: TurnDiff;
}>;

export const DiffView = Data.taggedEnum<DiffView>();

export const diffOf = (input: { readonly working: boolean; readonly diff: Loaded<TurnDiff> }) => {
  if (input.working) return DiffView.Working();
  const { diff } = input;

  if (diff.kind === "loading") return DiffView.Loading();

  if (diff.kind === "failed") return DiffView.Failed({ message: diff.message });

  const { files, others } = diff.value;

  return files.length === 0 ? DiffView.Empty({ others }) : DiffView.Files({ files, others });
};

const NO_FILES: Files = [];

/** The files the body, the hunks and the file screen read: none until the diff has loaded. */
export const filesOf = (diff: DiffView): Files =>
  DiffView.$is("Files")(diff) ? diff.files : NO_FILES;

/** What else changed during the Turn: known only with its diff, even one with no files. */
export const othersOf = (diff: DiffView): OtherChanges | null =>
  DiffView.$is("Files")(diff) || DiffView.$is("Empty")(diff) ? diff.others : null;

export interface DiffCounts {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
}

export interface DiffSection {
  /** The header's "3 files +12 −4", and the counts the captions read; null until it's known. */
  readonly counts: DiffCounts | null;
  /** The line where the diff would be, when it can't show yet or at all. */
  readonly problem: string | null;
}

export const DIFF_LOADING = "Reading this turn’s diff…";

export const DIFF_WORKING = "The diff shows when this turn ends.";

const countsOf = (files: Files): DiffCounts => ({
  files: files.length,
  added: files.reduce((n, f) => n + f.added, 0),
  removed: files.reduce((n, f) => n + f.removed, 0),
});

export const diffSectionOf = (diff: DiffView): DiffSection =>
  DiffView.$match(diff, {
    Working: () => ({ counts: null, problem: DIFF_WORKING }),
    Loading: () => ({ counts: null, problem: DIFF_LOADING }),
    Failed: ({ message }) => ({ counts: null, problem: message }),
    Empty: () => ({ counts: countsOf(NO_FILES), problem: null }),
    Files: ({ files }) => ({ counts: countsOf(files), problem: null }),
  });

/** What is open over the Review: a file by its path, and at most one sheet. */
export interface OverlayState {
  readonly file: string | null;
  readonly sheet:
    | { readonly kind: "none" }
    | { readonly kind: "ask"; readonly findingId: string }
    /** Opened for one run of the walkthrough; a later run doesn't reopen it. */
    | { readonly kind: "walkthrough"; readonly run: string };
}

export const NO_OVERLAY: OverlayState = { file: null, sheet: { kind: "none" } };

/** The walkthrough run a sheet opens for; null while it has no groups to show. */
export const walkthroughRun = (summary: RiskSummary | null): string | null =>
  summary === null || walkthroughLine(summary)?.groups == null
    ? null
    : `${summary.id}:${summary.walkthrough?.startedAt ?? ""}`;

export type SheetView = Data.TaggedEnum<{
  None: Record<never, never>;
  /** The finding as the summary has it now, not as it was when the sheet opened. */
  Ask: { readonly finding: RiskFinding };
  Walkthrough: { readonly groups: ReadonlyArray<IntentGroup> };
}>;

export const SheetView = Data.taggedEnum<SheetView>();

export interface OverlayView {
  /** The file screen's place in the loaded files; null when its file isn't there. */
  readonly file: number | null;
  readonly sheet: SheetView;
}

export interface OverlayInput {
  readonly state: OverlayState;
  readonly diff: DiffView;
  readonly summary: RiskSummary | null;
  /** MX-T's Critical confirmation is up: it owns the screen, so no sheet shows under it. */
  readonly confirming: boolean;
}

const sheetOf = ({ state, summary, confirming }: OverlayInput): SheetView => {
  const { sheet } = state;

  if (confirming || sheet.kind === "none") return SheetView.None();

  if (sheet.kind === "ask") {
    const finding = summary?.findings.find((f) => f.id === sheet.findingId);

    return finding === undefined ? SheetView.None() : SheetView.Ask({ finding });
  }

  const groups = walkthroughLine(summary)?.groups;

  return groups == null || walkthroughRun(summary) !== sheet.run
    ? SheetView.None()
    : SheetView.Walkthrough({ groups });
};

/** One overlay at a time: the confirmation and the walkthrough cover the file screen; Ask stands over it. */
export const overlayOf = (input: OverlayInput): OverlayView => {
  const { file } = input.state;
  const sheet = sheetOf(input);
  const covered = input.confirming || SheetView.$is("Walkthrough")(sheet);

  const index =
    file === null || covered ? -1 : filesOf(input.diff).findIndex((f) => f.diff.name === file);

  return { file: index === -1 ? null : index, sheet };
};
