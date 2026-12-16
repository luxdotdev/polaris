/** Appearance's theme cards (Paper MX-G): a dark card per dark theme, and the smaller Light card. */
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { FootScene } from "../horizon/index.tsx";
import { HILLS } from "../horizon/scene.ts";
import { type DarkTheme, type ThemeName, useTheme } from "../theme";
import { ACCESSIBILITY_SCALE, CHROME_TEXT_SCALE, CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { lightStatus } from "./model.ts";

/** Where the preview's highest hill stands, from its top. */
const PREVIEW_SKY = 34;

/** The theme's foot scene, as the horizon draws it, once the card's size is known. */
const Preview = ({ name }: { readonly name: ThemeName }) => {
  const [size, setSize] = useState<{ readonly width: number; readonly height: number } | null>(
    null
  );

  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) =>
        setSize({ width: layout.width, height: layout.height })
      }
    >
      {size === null ? null : <FootScene theme={name} {...size} sky={PREVIEW_SKY} />}
    </View>
  );
};

export const ThemeCard = ({
  name,
  title,
  caption,
}: {
  readonly name: DarkTheme;
  readonly title: string;
  readonly caption: string;
}) => {
  const theme = useTheme();
  const { colours } = theme;
  const chosen = theme.darkTheme === name;
  const wraps = useWindowDimensions().fontScale >= ACCESSIBILITY_SCALE;

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen }}
      accessibilityLabel={`${title}, ${caption}`}
      onPress={() => theme.setDarkTheme(name)}
      style={styles.card}
    >
      <View
        style={[
          styles.sky,
          { backgroundColor: HILLS[name].near },
          chosen
            ? { borderColor: colours.textStrong, borderWidth: 1.5 }
            : { borderColor: colours.hairline },
        ]}
      >
        <Preview name={name} />
        {chosen ? (
          <View style={[styles.check, { backgroundColor: colours.textStrong }]}>
            <Svg width={12} height={12} viewBox="0 0 12 12">
              <Path
                d="M2.5 6.2l2.3 2.3L9.5 3.8"
                fill="none"
                stroke={colours.panel}
                strokeWidth={1.7}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
          </View>
        ) : null}
      </View>
      <View style={styles.text}>
        <Text
          style={[styles.title, { color: colours.textStrong }]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {title}
        </Text>
        <Text
          style={[styles.caption, { color: colours.textSubtle }]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
          numberOfLines={wraps ? 0 : 1}
        >
          {caption}
        </Text>
      </View>
    </Pressable>
  );
};

/** The Light card: choosing it sets Appearance to Light; its note says when light shows. */
export const LightCard = () => {
  const { colours, source, setSource } = useTheme();
  const chosen = source === "light";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: chosen }}
      accessibilityLabel={`Light, light theme for daytime, ${lightStatus(source)}`}
      onPress={() => setSource("light")}
      style={[
        styles.light,
        { backgroundColor: colours.panel },
        chosen
          ? { borderColor: colours.textStrong, borderWidth: 1.5 }
          : { borderColor: colours.hairline },
      ]}
    >
      <View style={[styles.lightSky, { backgroundColor: HILLS.light.near }]}>
        <Preview name="light" />
      </View>
      <View style={[styles.text, styles.lightText]}>
        <Text
          style={[styles.title, { color: colours.textStrong }]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          Light
        </Text>
        <Text
          style={[styles.caption, { color: colours.textSubtle }]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          Light theme for daytime
        </Text>
      </View>
      <Text
        style={[styles.kicker, { color: colours.textSubtle }]}
        maxFontSizeMultiplier={CHROME_TEXT_SCALE}
      >
        {lightStatus(source)}
      </Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  card: { flex: 1, minWidth: 0, gap: 10 },
  sky: { height: 104, borderRadius: 14, borderWidth: 1, overflow: "hidden" },
  check: {
    position: "absolute",
    right: 8,
    top: 8,
    width: 20,
    height: 20,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  text: { gap: 1, paddingHorizontal: 2 },
  title: { ...mobileType.callout, fontWeight: "500", lineHeight: 20 },
  caption: { fontFamily: mobileType.footnote.fontFamily, fontSize: 12, lineHeight: 16 },
  light: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 6,
    paddingRight: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  lightSky: { width: 88, height: 52, borderRadius: 10, overflow: "hidden" },
  lightText: { flex: 1, minWidth: 0 },
  kicker: { fontFamily: mobileType.footnote.fontFamily, fontSize: 11, lineHeight: 14 },
});
