/** Loops on the Client (ADR 0122): the fold, the header's words, and their place on the rail. */
export { foldLoop, type LoopEvent, syncLoops } from "./fold.ts";

export { inRound, type ReturnPart, roundRow, type WellPart, wellsOf } from "./rail.ts";

export {
  clampRound,
  conditionParts,
  type ChipPart,
  type LeadDismissedList,
  type LeadDismissedView,
  leadDismissedOf,
  type LoopAction,
  type LoopReadingView,
  type LoopView,
  loopView,
  type Pip,
  readingView,
} from "./view.ts";

export { type EndConfirm, LoopLines, loopLinesOf, stopOf } from "./lines.ts";
