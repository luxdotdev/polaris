/** The quiet line under the file list for what else changed meanwhile; it opens the list. */
import type { OtherChanges as Others } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { changedByText, otherChangesTitle } from "../otherChanges.ts";

const Chevron = ({ open, colour }: { readonly open: boolean; readonly colour: string }) => (
  <Svg width={10} height={10} viewBox="0 0 12 12">
    <Path
      d={open ? "M2 4l4 4 4-4" : "M4 2l4 4-4 4"}
      fill="none"
      stroke={colour}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Svg>
);

export const OtherChanges = ({ others }: { readonly others: Others | null }) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const [open, setOpen] = useState(false);
  const title = otherChangesTitle(others);

  if (others === null || title === null) return null;

  const words = (
    <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.title}>
      {title}
    </Text>
  );

  // A Teammate is told only how many: there is no list to open.
  if (others.files.length === 0) return <View style={styles.line}>{words}</View>;

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.line}
      >
        <Chevron open={open} colour={colours.textSubtle} />
        {words}
      </Pressable>
      {open
        ? others.files.map((change) => (
            <View key={change.path} style={styles.row}>
              <Text
                maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
                numberOfLines={1}
                ellipsizeMode="head"
                style={styles.path}
              >
                {change.path}
              </Text>
              <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} numberOfLines={1} style={styles.by}>
                {changedByText(change)}
              </Text>
            </View>
          ))
        : null}
      {open && others.more > 0 ? (
        <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={[styles.row, styles.by]}>
          and {others.more} more
        </Text>
      ) : null}
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  line: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 8 },
  title: { ...mobileType.footnote, flexShrink: 1, color: colours.textSubtle },
  row: { gap: 1, paddingVertical: 6, paddingLeft: 26, paddingRight: 8 },
  path: { ...mobileType.index, fontSize: 13, lineHeight: 18, color: colours.textDefault },
  by: { ...mobileType.footnote, color: colours.textSubtle },
}));
