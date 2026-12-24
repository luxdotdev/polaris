/**
 * The thread's Aside: the sheet, opened by `/btw` from the composer (the thread controller asks)
 * or the header's way back, and Bring into session, which fills the composer and sends nothing.
 * Apart from what draws it, so it runs in tests without React Native.
 */
import type { AsideEntry, HarnessKind } from "@polaris/protocol";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ThreadController } from "../thread/controller.ts";
import type { SessionFold } from "../thread/fold.ts";
import type { AsideSheetProps } from "./AsideSheet.tsx";
import { idleAsides } from "./controller.ts";
import { asideView, bringInto } from "./model.ts";
import { asideSheetOf } from "./sheetView.ts";

export interface AsideContext {
  readonly host: string;
  readonly awayLabel: string | null;
  readonly harness: HarnessKind;
}

export interface AsideSheetState {
  /** The header's way back to the sheet, while the session has any Aside, open or cleared. */
  readonly onOpen: (() => void) | null;
  /** Null until the thread opens. */
  readonly sheet: AsideSheetProps | null;
}

const noSubscribe = () => () => {};

export const useAsideSheet = (
  controller: ThreadController | null,
  fold: SessionFold | null,
  context: AsideContext
): AsideSheetState => {
  const asides = controller?.asides ?? null;

  const state = useSyncExternalStore(
    asides?.subscribe ?? noSubscribe,
    () => asides?.get() ?? idleAsides
  );

  const view = useMemo(() => asideView(fold?.asides ?? []), [fold?.asides]);
  const away = context.awayLabel !== null;

  useEffect(() => {
    if (away) asides?.dismiss();
  }, [asides, away]);

  // The latch lives in the session's controller: a new session's sheet starts closed.
  const close = () => asides?.sheet({ type: "close" });

  const bringIn = (entry: AsideEntry) => {
    controller?.type(bringInto(controller.get().text, entry));
    close();
  };

  if (asides === null) return { onOpen: null, sheet: null };

  return {
    onOpen: (fold?.asides.length ?? 0) === 0 ? null : () => asides.sheet({ type: "open" }),
    sheet: {
      open: state.sheet.value === "open",
      view,
      sheet: asideSheetOf({
        view,
        asking: state.asking,
        failure: state.failure,
        draft: state.draft,
        away,
      }),
      draft: state.draft,
      earlierShown: state.sheet.context.earlier,
      sessionHarness: context.harness,
      host: context.host,
      awayLabel: context.awayLabel,
      onType: asides.type,
      onAsk: () => void asides.ask(),
      onStop: (entry) => void asides.stop(entry.id),
      onClear: () => void asides.clear(view.answering?.id ?? null),
      onBringIn: bringIn,
      onEarlier: () => asides.sheet({ type: "earlier" }),
      onClose: close,
    },
  };
};
