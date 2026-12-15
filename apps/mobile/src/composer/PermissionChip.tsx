/**
 * The permission-mode chip beside the model chip on a new session (Paper MR-4a; the Desktop App's
 * `PermissionChip`): a shield and the mode, opening a sheet of the modes the Host and Harness keep.
 */
import type { PermissionMode } from "@polaris/protocol";
import { useEffect, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text } from "react-native";
import Svg, { Path } from "react-native-svg";
import type { PermissionOption } from "../newSession/model.ts";
import { InstrumentSheet, SheetHeader, Well } from "../sheet";
import { useTheme } from "../theme";
import { CONTROL_TEXT_SCALE } from "../theme/textScale.ts";
import { Chevron } from "./ControlRow.tsx";
import { SheetOption } from "./ModelSheet.tsx";
import { mobileType } from "@polaris/ui/tokens";

const Shield = ({ colour }: { readonly colour: string }) => (
  <Svg width={14} height={14} viewBox="0 0 14 14">
    <Path
      d="M7 1.5l4.5 1.6v3.6c0 2.8-1.9 4.9-4.5 5.8C4.4 11.6 2.5 9.5 2.5 6.7V3.1z"
      fill="none"
      stroke={colour}
      strokeWidth={1.3}
      strokeLinejoin="round"
    />
  </Svg>
);

export interface PermissionChipProps {
  readonly mode: PermissionMode;
  /** The modes offered, in the Desktop App's order. */
  readonly options: ReadonlyArray<PermissionOption>;
  readonly onPick: (mode: PermissionMode) => void;
}

export const PermissionChip = ({ mode, options, onPick }: PermissionChipProps) => {
  const { colours } = useTheme();
  const [open, setOpen] = useState(false);
  const label = options.find((o) => o.mode === mode)?.label ?? mode;
  const close = () => setOpen(false);

  // Nothing in the sheet is typed: the keyboard goes down rather than cover the modes.
  useEffect(() => {
    if (open) Keyboard.dismiss();
  }, [open]);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Permissions: ${label}`}
        testID="permission-mode"
        style={[styles.chip, { backgroundColor: colours.raised, borderColor: colours.hairline }]}
      >
        <Shield colour={colours.textSubtle} />
        <Text
          style={[styles.label, { color: colours.textDefault }]}
          numberOfLines={1}
          maxFontSizeMultiplier={CONTROL_TEXT_SCALE}
        >
          {label}
        </Text>
        <Chevron colour={colours.textFaint} />
      </Pressable>
      <InstrumentSheet open={open} onClose={close} detents={["medium"]}>
        <SheetHeader title="Permissions" onClose={close} />
        <Well style={styles.well}>
          {options.map((option) => (
            <SheetOption
              key={option.mode}
              title={option.label}
              detail={option.detail}
              on={option.mode === mode}
              onPress={() => {
                onPick(option.mode);
                close();
              }}
            />
          ))}
        </Well>
      </InstrumentSheet>
    </>
  );
};

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  label: { ...mobileType.footnote, lineHeight: 16, fontWeight: "500", flexShrink: 1 },
  well: { paddingVertical: 2, paddingHorizontal: 0, gap: 0 },
});
