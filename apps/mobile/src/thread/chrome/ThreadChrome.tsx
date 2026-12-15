/**
 * The thread's floating chrome (Paper MR-1a to MR-1d; ENG-1660): round buttons (back; compose and
 * more) and a compact two-line title over the transcript, under a scroll-edge fade. It hides on
 * scrolling back and returns on scrolling forward (`visibility.ts`); Reduce Motion cuts, no slide.
 * Folded landscape (MR-1c) carries it all in one pill.
 */
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useEffect } from "react";
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { type MobileColours, themedStyles, useReducedMotion, useTheme } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";

/** How far the chrome slides up as it hides; it fades with it. */
const LIFT = 12;

const DURATION = 220;

export interface ThreadChromeProps {
  readonly arrangement: "buttons" | "pill";
  readonly shown: boolean;
  readonly title: string;
  /** Before the title: the session's Celestial, the slot the rise lands in (MX-AS). */
  readonly leading?: ReactNode | undefined;
  /** The second line: the state and the turn, or a constellation's progress. */
  readonly subtitle: ReactNode;
  readonly onBack: () => void;
  /** Starts a new Agent Session; absent where there is none to start (a worker). */
  readonly onCompose?: (() => void) | undefined;
  /** Opens More; absent when it holds nothing, so there is no More. */
  readonly onMore?: (() => void) | undefined;
  /** Rare marks that ride under the right buttons: a Critical count, the Aside, who is watching. */
  readonly extras?: ReactNode | undefined;
  /** The chrome's height, for the transcript to scroll clear of it. */
  readonly onHeight?: ((height: number) => void) | undefined;
}

const Glass = ({
  label,
  onPress,
  children,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.glyphButton, pressed ? styles.pressed : null]}
    >
      {children}
    </Pressable>
  );
};

/** Back, compose and more as text glyphs: SF Symbols would need a native module (ENG-1660). */
const Glyph = ({ children }: { readonly children: string }) => (
  <Text style={useStyles().glyph} allowFontScaling={false}>
    {children}
  </Text>
);

const Titles = ({
  title,
  leading,
  subtitle,
  inline,
}: {
  readonly title: string;
  readonly leading: ReactNode;
  readonly subtitle: ReactNode;
  readonly inline: boolean;
}) => {
  const styles = useStyles();

  return (
    <View style={inline ? styles.titlesInline : styles.titles}>
      <View style={styles.titleRow}>
        {leading}
        <Text
          style={[styles.title, inline ? styles.titleInline : null]}
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_TEXT_SCALE}
          accessibilityRole="header"
        >
          {title}
        </Text>
      </View>
      <View style={inline ? styles.subtitleInline : styles.subtitle}>{subtitle}</View>
    </View>
  );
};

/** The fade behind the chrome: the ground at the top, clear where the transcript shows through. */
/** How far the fade runs past the chrome, so text never sits under the subtitle. */
const FADE_TAIL = 24;

const EdgeFade = ({ colours }: { readonly colours: MobileColours }) => (
  <Svg style={useStyles().fade} width="100%" height="100%" preserveAspectRatio="none">
    <Defs>
      <LinearGradient id="edge" x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor={colours.ground} stopOpacity={1} />
        <Stop offset="0.8" stopColor={colours.ground} stopOpacity={1} />
        <Stop offset="1" stopColor={colours.ground} stopOpacity={0} />
      </LinearGradient>
    </Defs>
    <Rect x="0" y="0" width="100%" height="100%" fill="url(#edge)" />
  </Svg>
);

export const ThreadChrome = ({
  arrangement,
  shown,
  title,
  leading,
  subtitle,
  onBack,
  onCompose,
  onMore,
  extras,
  onHeight,
}: ThreadChromeProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const reduced = useReducedMotion();
  const progress = useSharedValue(shown ? 1 : 0);

  useEffect(() => {
    progress.set(reduced ? (shown ? 1 : 0) : withTiming(shown ? 1 : 0, { duration: DURATION }));
  }, [shown, reduced, progress]);

  const motion = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: (progress.get() - 1) * LIFT }],
  }));

  const measure = (event: LayoutChangeEvent) => onHeight?.(event.nativeEvent.layout.height);

  return (
    <Animated.View
      style={[styles.chrome, motion]}
      pointerEvents={shown ? "box-none" : "none"}
      onLayout={measure}
    >
      <EdgeFade colours={colours} />
      {arrangement === "pill" ? (
        <View style={styles.pill}>
          <Pressable
            onPress={onBack}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={styles.pillBack}
          >
            <Glyph>‹</Glyph>
          </Pressable>
          <Titles title={title} leading={leading} subtitle={subtitle} inline />
          {onMore === undefined ? null : (
            <>
              <View style={styles.pillRule} />
              <Pressable
                onPress={onMore}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="More"
                style={styles.pillBack}
              >
                <Glyph>•••</Glyph>
              </Pressable>
            </>
          )}
        </View>
      ) : (
        <View style={styles.row}>
          <View style={styles.round}>
            <Glass label="Back" onPress={onBack}>
              <Glyph>‹</Glyph>
            </Glass>
          </View>
          <Titles title={title} leading={leading} subtitle={subtitle} inline={false} />
          <View style={styles.right}>
            {onCompose === undefined && onMore === undefined ? null : (
              <View style={styles.capsule}>
                {onCompose === undefined ? null : (
                  <Glass label="New session" onPress={onCompose}>
                    <Glyph>✎</Glyph>
                  </Glass>
                )}
                {onMore === undefined ? null : (
                  <Glass label="More" onPress={onMore}>
                    <Glyph>•••</Glyph>
                  </Glass>
                )}
              </View>
            )}
          </View>
        </View>
      )}
      {extras === undefined ? null : <View style={styles.extras}>{extras}</View>}
    </Animated.View>
  );
};

const BUTTON = 44;

const useStyles = themedStyles((colours) => ({
  chrome: { position: "absolute", top: 0, left: 0, right: 0, paddingBottom: 18 },
  fade: { position: "absolute", top: 0, left: 0, right: 0, bottom: -FADE_TAIL },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 6,
  },
  round: {
    width: BUTTON,
    height: BUTTON,
    borderRadius: BUTTON / 2,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
    alignItems: "center",
    justifyContent: "center",
  },
  // Wide enough for compose and more, so the title stays centred against it.
  right: { width: 2 * BUTTON + 8, alignItems: "flex-end" },
  capsule: {
    flexDirection: "row",
    height: BUTTON,
    paddingHorizontal: 4,
    borderRadius: BUTTON / 2,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
    alignItems: "center",
  },
  glyphButton: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  glyph: { fontSize: 22, lineHeight: 26, color: colours.textStrong },
  pressed: { opacity: 0.6 },
  titles: { flex: 1, minWidth: 0, alignItems: "center", gap: 1 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  title: {
    ...mobileType.title,
    fontWeight: "600",
    color: colours.textStrong,
    textAlign: "center",
    flexShrink: 1,
  },
  subtitle: { flexDirection: "row", maxWidth: "100%" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "70%",
    gap: 10,
    height: BUTTON,
    marginLeft: 16,
    marginTop: 6,
    paddingHorizontal: 6,
    borderRadius: BUTTON / 2,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
  },
  pillBack: { width: 34, height: 40, alignItems: "center", justifyContent: "center" },
  pillRule: { width: 1, height: 22, backgroundColor: colours.hairline },
  titlesInline: { flexShrink: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  titleInline: { flexShrink: 1 },
  subtitleInline: { flexShrink: 1, minWidth: 0, flexDirection: "row" },
  extras: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 6,
  },
}));
