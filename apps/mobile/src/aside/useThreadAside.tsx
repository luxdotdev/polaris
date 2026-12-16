/**
 * The thread's Aside: the sheet, opened by `/btw` from the composer (the thread controller asks)
 * or the header's way back, and Bring into session, which fills the composer and sends nothing.
 */
import type { AsideEntry, HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, Text } from "react-native";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import type { ThreadController } from "../thread/controller.ts";
import type { SessionFold } from "../thread/fold.ts";
import { AsideSheet } from "./AsideSheet.tsx";
import type { AsideState } from "./controller.ts";
import { asideView, bringInto } from "./model.ts";

export interface ThreadAside {
  /** The header's entry point while the session has any Aside, open or cleared. */
  readonly pill: ReactNode;
  readonly sheet: ReactNode;
}

const idle: AsideState = { draft: "", asking: false, failure: null, shown: 0 };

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
  const state = useSyncExternalStore(asides?.subscribe ?? noSubscribe, () => asides?.get() ?? idle);
  const view = useMemo(() => asideView(fold?.asides ?? []), [fold?.asides]);
  // Open by the pill, or by a `/btw` the sheet hasn't shown since it last closed.
  const [held, setHeld] = useState({ pill: false, seen: state.shown });
  const open = held.pill || state.shown > held.seen;
  const close = () => setHeld({ pill: false, seen: state.shown });

  const bringIn = (entry: AsideEntry) => {
    controller?.type(bringInto(controller.get().text, entry));
    close();
  };

  const pill =
    (fold?.asides.length ?? 0) === 0 ? null : (
      <Pressable
        style={styles.pill}
        onPress={() => setHeld({ pill: true, seen: state.shown })}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Open the aside"
      >
        <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          Aside
        </Text>
      </Pressable>
    );

  const sheet =
    asides === null ? null : (
      <AsideSheet
        open={open}
        view={view}
        state={state}
        sessionHarness={context.harness}
        host={context.host}
        awayLabel={context.awayLabel}
        onType={asides.type}
        onAsk={() => void asides.ask()}
        onStop={(entry) => void asides.stop(entry.id)}
        onClear={() => void asides.clear()}
        onBringIn={bringIn}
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
