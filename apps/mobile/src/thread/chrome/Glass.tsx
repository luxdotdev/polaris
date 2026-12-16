/**
 * The chrome's material and icons (ENG-1660): Liquid Glass shapes with SF Symbols on iOS 26, and
 * P2's plain panels and text glyphs wherever glass or symbols aren't drawn (`surface.ts`).
 */
import { type GlassEffectStyleConfig, GlassView } from "expo-glass-effect";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { type StyleProp, Text, View, type ViewStyle } from "react-native";
import { themedStyles, useTheme } from "../../theme/index.ts";
import type { ChromeSurface } from "./surface.ts";

/** A glass shape, or the plain panel P2 drew in its place. */
export const Surface = ({
  surface,
  style,
  glass,
  interactive = true,
  children,
}: {
  readonly surface: ChromeSurface;
  readonly style: StyleProp<ViewStyle>;
  /** The glass's style; `none` dissolves it natively as the chrome hides. */
  readonly glass?: GlassEffectStyleConfig | undefined;
  /** Glass that answers a touch, as iOS's own bar buttons do. */
  readonly interactive?: boolean;
  readonly children: ReactNode;
}) => {
  const styles = useStyles();
  const { scheme } = useTheme();

  return surface === "glass" ? (
    <GlassView
      style={[style, styles.glass]}
      glassEffectStyle={glass ?? "regular"}
      colorScheme={scheme}
      isInteractive={interactive}
    >
      {children}
    </GlassView>
  ) : (
    <View style={[style, styles.plain]}>{children}</View>
  );
};

/** The SF Symbol behind each of the chrome's buttons, and the glyph where there are no symbols. */
const ICONS = {
  back: { symbol: "chevron.backward", glyph: "‹" },
  compose: { symbol: "square.and.pencil", glyph: "✎" },
  more: { symbol: "ellipsis", glyph: "•••" },
  latest: { symbol: "arrow.down", glyph: "↓" },
} as const;

export type ChromeIconName = keyof typeof ICONS;

const ICON_SIZE = 20;

const Glyph = ({ children }: { readonly children: string }) => (
  <Text style={useStyles().glyph} allowFontScaling={false}>
    {children}
  </Text>
);

export const ChromeIcon = ({ name }: { readonly name: ChromeIconName }) => {
  const { colours } = useTheme();
  const icon = ICONS[name];

  return (
    <SymbolView
      name={icon.symbol}
      size={ICON_SIZE}
      weight="medium"
      tintColor={colours.textStrong}
      fallback={<Glyph>{icon.glyph}</Glyph>}
    />
  );
};

const useStyles = themedStyles((colours) => ({
  glass: { overflow: "hidden" },
  plain: { borderWidth: 1, borderColor: colours.hairline, backgroundColor: colours.panel },
  glyph: { fontSize: 22, lineHeight: 26, color: colours.textStrong },
}));
