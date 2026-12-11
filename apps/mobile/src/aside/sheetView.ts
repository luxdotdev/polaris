/**
 * What the Aside sheet shows (17-3), from the controller's state, the session's Asides and the
 * Connection State together: one function decides the body, the line over the field, the field
 * and the chips, so none of them reads a flag the others don't.
 */
import type { AsideEntry } from "@polaris/protocol";
import { Data } from "effect";
import type { AsideFailed } from "./controller.ts";
import type { AsideView } from "./model.ts";
import type { AsideFailure } from "./source.ts";

export type SheetBody = Data.TaggedEnum<{
  /** Nothing asked yet: the hint. */
  Hint: Record<never, never>;
  /** The open Aside's entries, then the question on its way until the fold has it. */
  Exchanges: {
    readonly entries: ReadonlyArray<AsideEntry>;
    readonly pending: string | null;
  };
}>;

export const SheetBody = Data.taggedEnum<SheetBody>();

export type SheetNotice = Data.TaggedEnum<{
  None: Record<never, never>;
  Away: Record<never, never>;
  Failed: { readonly failure: AsideFailure };
}>;

export const SheetNotice = Data.taggedEnum<SheetNotice>();

export interface AsideSheetInput {
  readonly view: AsideView;
  readonly asking: string | null;
  readonly failure: AsideFailed | null;
  readonly draft: string;
  readonly away: boolean;
}

export interface AsideSheetView {
  readonly body: SheetBody;
  readonly notice: SheetNotice;
  /** The field takes a question. */
  readonly editable: boolean;
  /** The button is Stop for this entry, else Ask. */
  readonly stop: AsideEntry | null;
  /** The button can be pressed. */
  readonly pressable: boolean;
  /** Clear aside: null when there's no open Aside, else whether it can be pressed. */
  readonly clear: { readonly disabled: boolean } | null;
}

/** The question the fold already shows, answering, is no longer on its way. */
const pendingOf = (asking: string | null, entries: ReadonlyArray<AsideEntry>) =>
  asking !== null && !entries.some((e) => e.status === "answering" && e.question === asking)
    ? asking
    : null;

/** A failure belongs to its moment: an answer that started since makes it old news. */
const noticeOf = ({ away, failure, view }: AsideSheetInput): SheetNotice => {
  if (away) return SheetNotice.Away();

  if (failure === null || failure.during !== (view.answering?.id ?? null))
    return SheetNotice.None();

  return SheetNotice.Failed({ failure: failure.reason });
};

export const asideSheetOf = (input: AsideSheetInput): AsideSheetView => {
  const { view, asking, away } = input;
  const entries = view.open?.entries ?? [];
  const pending = pendingOf(asking, entries);
  const answering = view.answering;
  const editable = !away && answering === null && asking === null;

  return {
    body:
      entries.length === 0 && pending === null
        ? SheetBody.Hint()
        : SheetBody.Exchanges({ entries, pending }),
    notice: noticeOf(input),
    editable,
    stop: answering,
    pressable: !away && (answering !== null || (editable && input.draft.trim() !== "")),
    clear: entries.length === 0 ? null : { disabled: away },
  };
};
