/** The thread's Aside as it is drawn: the header's pill and the sheet, from `useAsideSheet`. */
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { Pressable, Text } from "react-native";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import type { ThreadController } from "../thread/controller.ts";
import type { SessionFold } from "../thread/fold.ts";
import { AsideSheet } from "./AsideSheet.tsx";
import { type AsideContext, useAsideSheet } from "./useAsideSheet.ts";

export interface ThreadAside {
  /** The header's entry point while the session has any Aside, open or cleared. */
  readonly pill: ReactNode;
  readonly sheet: ReactNode;
}

export const useThreadAside = (
  controller: ThreadController | null,
  fold: SessionFold | null,
  context: AsideContext
): ThreadAside => {
  const styles = useStyles();
  const { onOpen, sheet } = useAsideSheet(controller, fold, context);

  return {
    pill:
      onOpen === null ? null : (
        <Pressable
          style={styles.pill}
          onPress={onOpen}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Open the aside"
        >
          <Text style={styles.label} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            Aside
          </Text>
        </Pressable>
      ),
    sheet: sheet === null ? null : <AsideSheet {...sheet} />,
  };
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
