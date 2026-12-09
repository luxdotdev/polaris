/** Pieces the claim and stats sheets share (Paper MX-AA, MX-AB): the kicker head and close. */
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { SectionHeader } from "../../typography/SectionHeader.tsx";

/** The header over the sheet's subject ("Claim · B3 · attempt 2"), after a dot if given. */
export const Kicker = ({ text, dot }: { readonly text: string; readonly dot?: string }) => {
  const styles = useStyles();

  return (
    <View style={styles.kickerRow}>
      {dot === undefined ? null : <View style={[styles.dot, { backgroundColor: dot }]} />}
      <SectionHeader>{text}</SectionHeader>
    </View>
  );
};

/** The sheet's head: its subject on the leading side, a round close at the trailing edge. */
export const SheetHead = ({
  children,
  onClose,
}: {
  readonly children: ReactNode;
  readonly onClose: () => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <View style={styles.head}>
      <View style={styles.subject}>{children}</View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        hitSlop={8}
        onPress={onClose}
        style={({ pressed }) => [styles.close, pressed && styles.pressed]}
      >
        <Svg width={12} height={12} viewBox="0 0 12 12">
          <Path
            d="M1 1l10 10M11 1L1 11"
            stroke={colours.textSubtle}
            strokeWidth={1.6}
            strokeLinecap="round"
          />
        </Svg>
      </Pressable>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  kickerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  subject: { flex: 1, minWidth: 0, gap: 4 },
  close: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colours.raised,
  },
  pressed: { transform: [{ scale: 0.94 }] },
}));
