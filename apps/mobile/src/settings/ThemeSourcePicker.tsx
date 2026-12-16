/** Appearance's System, Light and Dark, as the Desktop App's segmented pill. */
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme";
import { CHROME_TEXT_SCALE } from "../theme/textScale.ts";
import { THEME_SOURCES } from "./model.ts";

export const ThemeSourcePicker = () => {
  const { colours, source, setSource } = useTheme();

  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel="Appearance"
      style={[styles.pill, { backgroundColor: colours.well, borderColor: colours.hairline }]}
    >
      {THEME_SOURCES.map((choice) => {
        const on = choice.source === source;

        return (
          <Pressable
            key={choice.source}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => setSource(choice.source)}
            style={[
              styles.segment,
              on ? { backgroundColor: colours.raisedControl, borderColor: colours.edge } : null,
            ]}
          >
            <Text
              style={[styles.label, { color: on ? colours.textStrong : colours.textSubtle }]}
              maxFontSizeMultiplier={CHROME_TEXT_SCALE}
            >
              {choice.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  pill: { flexDirection: "row", padding: 3, borderRadius: 999, borderWidth: 1 },
  segment: {
    flex: 1,
    minHeight: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "transparent",
  },
  label: { ...mobileType.footnote, fontWeight: "500" },
});
