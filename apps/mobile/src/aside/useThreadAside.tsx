/**
 * The thread's Aside: the sheet's open state, `/btw` from the composer, the header's way back to
 * the open Aside, and Bring into session, which fills the composer and sends nothing.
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
import { askFromComposer, type AsideState } from "./controller.ts";
import { asideView, bringInto } from "./model.ts";

export interface ThreadAside {
  /** Send in the thread composer: true when it was `/btw`, which this asks and opens. */
  readonly intercept: () => boolean;
  /** The header's entry point while the session has an open Aside. */
  readonly pill: ReactNode;
  readonly sheet: ReactNode;
}

const idle: AsideState = { draft: "", asking: false, failure: null };

const noSubscribe = () => () => {};

export const useThreadAside = (
  controller: ThreadController | null,
  fold: SessionFold | null,
  context: { readonly host: string; readonly away: boolean; readonly harness: HarnessKind }
): ThreadAside => {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const asides = controller?.asides ?? null;
  const state = useSyncExternalStore(asides?.subscribe ?? noSubscribe, () => asides?.get() ?? idle);
  const view = useMemo(() => asideView(fold?.asides ?? []), [fold?.asides]);

  const intercept = () => {
    if (controller === null) return false;
    const composer = { text: () => controller.get().text, type: controller.type };
    const asked = askFromComposer(composer, controller.asides);

    if (asked) setOpen(true);

    return asked;
  };

  const bringIn = (entry: AsideEntry) => {
    controller?.type(bringInto(controller.get().text, entry));
    setOpen(false);
  };

  const pill =
    view.open === null ? null : (
      <Pressable
        style={styles.pill}
        onPress={() => setOpen(true)}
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
        away={context.away}
        onType={asides.type}
        onAsk={() => void asides.ask()}
        onStop={(entry) => void asides.stop(entry.id)}
        onClear={() => void asides.clear()}
        onBringIn={bringIn}
        onClose={() => setOpen(false)}
      />
    );

  return { intercept, pill, sheet };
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
