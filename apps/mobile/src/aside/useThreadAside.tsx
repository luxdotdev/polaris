/**
 * The thread's Aside: the sheet, opened by `/btw` from the composer (the thread controller asks)
 * or the header's way back, and Bring into session, which fills the composer and sends nothing.
 */
import type { AsideEntry, HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useEffect, useMemo, useSyncExternalStore } from "react";
import { Pressable, Text } from "react-native";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import type { ThreadController } from "../thread/controller.ts";
import type { SessionFold } from "../thread/fold.ts";
import { AsideSheet } from "./AsideSheet.tsx";
import { idleAsides } from "./controller.ts";
import { asideView, bringInto } from "./model.ts";
import { asideSheetOf } from "./sheetView.ts";

export interface ThreadAside {
  /** The header's entry point while the session has any Aside, open or cleared. */
  readonly pill: ReactNode;
  readonly sheet: ReactNode;
}

const noSubscribe = () => () => {};

export const useThreadAside = (
  controller: ThreadController | null,
  fold: SessionFold | null,
  context: {
    readonly host: string;
    readonly awayLabel: string | null;
    readonly harness: HarnessKind;
  }
): ThreadAside => {
  const styles = useStyles();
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

  if (asides === null) return { pill: null, sheet: null };

  const pill =
    (fold?.asides.length ?? 0) === 0 ? null : (
      <Pressable
        style={styles.pill}
        onPress={() => asides.sheet({ type: "open" })}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Open the aside"
      >
        <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          Aside
        </Text>
      </Pressable>
    );

  const sheet = (
    <AsideSheet
      open={state.sheet.value === "open"}
      view={view}
      sheet={asideSheetOf({
        view,
        asking: state.asking,
        failure: state.failure,
        draft: state.draft,
        away,
      })}
      draft={state.draft}
      earlierShown={state.sheet.context.earlier}
      sessionHarness={context.harness}
      host={context.host}
      awayLabel={context.awayLabel}
      onType={asides.type}
      onAsk={() => void asides.ask()}
      onStop={(entry) => void asides.stop(entry.id)}
      onClear={() => void asides.clear(view.answering?.id ?? null)}
      onBringIn={bringIn}
      onEarlier={() => asides.sheet({ type: "earlier" })}
      onClose={close}
    />
  );

  return { pill, sheet };
};

const useStyles = themedStyles((colours) => ({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
  },
  label: { ...mobileType.footnote, fontWeight: "500", color: colours.textDefault },
}));
