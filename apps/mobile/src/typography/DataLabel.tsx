/**
 * A 1–3 word data label in mono caps ("CRITICAL", "LAST FAILURE", "FILE 3 OF 12"; DESIGN.md, Type):
 * never an action, prose or a section, whose header is `SectionHeader`. Pass its words in sentence
 * case; the caps are drawn, so VoiceOver reads the words.
 */
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { type StyleProp, StyleSheet, Text, type TextStyle } from "react-native";
import { useTheme } from "../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../theme/textScale.ts";

export interface DataLabelProps {
  readonly children: ReactNode;
  /** Overrides the subtle colour (a severity's text). */
  readonly color?: string;
  /** Layout only: the type is the label's own. */
  readonly style?: StyleProp<TextStyle>;
  /** How far Dynamic Type grows it; chrome by default. */
  readonly maxFontSizeMultiplier?: number;
}

export const DataLabel = ({
  children,
  color,
  style,
  maxFontSizeMultiplier = CHROME_TEXT_SCALE,
}: DataLabelProps) => {
  const { colours } = useTheme();

  return (
    <Text
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[styles.label, { color: color ?? colours.textSubtle }, style]}
    >
      {children}
    </Text>
  );
};

const styles = StyleSheet.create({
  // Tracked 0.08em.
  label: {
    ...mobileType.index,
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "500",
    letterSpacing: 0.88,
    textTransform: "uppercase",
  },
});
