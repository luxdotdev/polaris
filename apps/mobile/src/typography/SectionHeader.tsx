/**
 * A section's header in sentence case on `mobileType.section` (DESIGN.md, Mobile chrome redesign,
 * Type). Mono caps stay for 1–3 word data labels only; a section or group header uses this.
 */
import { mobileType } from "@polaris/ui/tokens";
import type { ReactNode } from "react";
import { type StyleProp, Text, type TextProps, type TextStyle } from "react-native";
import { useTheme } from "../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../theme/textScale.ts";

export interface SectionHeaderProps {
  readonly children: ReactNode;
  /** Overrides the subtle colour (the needs you hero's amber, a severity tint). */
  readonly color?: string;
  readonly style?: StyleProp<TextStyle>;
  readonly numberOfLines?: number;
  /** Where a truncated header loses text; "middle" keeps a long name's distinguishing tail. */
  readonly ellipsizeMode?: TextProps["ellipsizeMode"];
  readonly accessibilityLabel?: string;
  /** How far Dynamic Type grows it; chrome by default. */
  readonly maxFontSizeMultiplier?: number;
}

export const SectionHeader = ({
  children,
  color,
  style,
  numberOfLines,
  ellipsizeMode,
  accessibilityLabel,
  maxFontSizeMultiplier = CHROME_TEXT_SCALE,
}: SectionHeaderProps) => {
  const { colours } = useTheme();

  return (
    <Text
      accessibilityRole="header"
      {...(accessibilityLabel === undefined ? {} : { accessibilityLabel })}
      {...(numberOfLines === undefined ? {} : { numberOfLines })}
      {...(ellipsizeMode === undefined ? {} : { ellipsizeMode })}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[mobileType.section, { color: color ?? colours.textSubtle }, style]}
    >
      {children}
    </Text>
  );
};
