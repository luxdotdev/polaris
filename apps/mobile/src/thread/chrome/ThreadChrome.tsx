/**
 * The thread's floating chrome (Paper MR-1a to MR-1d; ENG-1660): round buttons (back; compose and
 * more) and a compact two-line title over the transcript, under a scroll-edge fade. It hides on
 * scrolling back and returns on scrolling forward (`visibility.ts`); Reduce Motion cuts, no slide.
 * Folded landscape (MR-1c) carries it all in one pill. On iOS 26 it stands on Liquid Glass with SF
 * Symbols (`Glass.tsx`); elsewhere on P2's plain panels.
 */
import { mobileType } from "@polaris/ui/tokens";
import type { GlassEffectStyleConfig } from "expo-glass-effect";
import { type ReactNode, useEffect } from "react";
import { type LayoutChangeEvent, Pressable, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { type MobileColours, themedStyles, useReducedMotion, useTheme } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { ChromeIcon, Surface } from "./Glass.tsx";
import type { ChromeSurface } from "./surface.ts";
import { useChromeSurface } from "./useChromeSurface.ts";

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

const Button = ({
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

const Titles = ({
  title,
  leading,
  subtitle,
  inline,
  surface,
  glass,
}: {
  readonly title: string;
  readonly leading: ReactNode;
  readonly subtitle: ReactNode;
  readonly inline: boolean;
  readonly surface: ChromeSurface;
  readonly glass: GlassEffectStyleConfig;
}) => {
  const styles = useStyles();

  const lines = (
    <>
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
    </>
  );

  if (inline) return <View style={styles.titlesInline}>{lines}</View>;

  // On glass the titles get a capsule of their own, as iOS 26's threads do; P2 set them bare.
  return (
    <View style={styles.titles}>
      {surface === "glass" ? (
        <Surface surface="glass" glass={glass} style={styles.titleCapsule} interactive={false}>
          {lines}
        </Surface>
      ) : (
        lines
      )}
    </View>
  );
};

/** How far the fade runs past the chrome, so text never sits under the subtitle. */
const FADE_TAIL = 24;

/**
 * The fade behind the chrome: the ground at the top, clear where the transcript shows through. Over
 * glass it is a light scroll edge, so the transcript shows through the glass, blurred.
 */
const EdgeFade = ({
  colours,
  surface,
}: {
  readonly colours: MobileColours;
  readonly surface: ChromeSurface;
}) => {
  const styles = useStyles();
  const solid = surface === "plain";

  return (
    <Svg
      style={solid ? styles.fade : styles.fadeGlass}
      width="100%"
      height="100%"
      preserveAspectRatio="none"
    >
      <Defs>
        <LinearGradient id="edge" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={colours.ground} stopOpacity={solid ? 1 : 0.7} />
          <Stop
            offset={solid ? 0.8 : 0.4}
            stopColor={colours.ground}
            stopOpacity={solid ? 1 : 0.35}
          />
          <Stop offset="1" stopColor={colours.ground} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill="url(#edge)" />
    </Svg>
  );
};

interface Arranged {
  readonly surface: ChromeSurface;
  /** Glass dissolves natively as the chrome hides, rather than fading with it. */
  readonly glass: GlassEffectStyleConfig;
  readonly titles: ReactNode;
  readonly onBack: () => void;
  readonly onCompose: (() => void) | undefined;
  readonly onMore: (() => void) | undefined;
}

/** MR-1c: folded landscape carries back, the titles and More in one pill. */
const Pill = ({ surface, glass, titles, onBack, onMore }: Arranged) => {
  const styles = useStyles();

  return (
    <Surface surface={surface} glass={glass} style={styles.pill}>
      <Pressable
        onPress={onBack}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel="Back"
        style={styles.pillBack}
      >
        <ChromeIcon name="back" />
      </Pressable>
      {titles}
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
            <ChromeIcon name="more" />
          </Pressable>
        </>
      )}
    </Surface>
  );
};

/** MR-1a: a round back button, the titles, and compose and More in a capsule. */
const Buttons = ({ surface, glass, titles, onBack, onCompose, onMore }: Arranged) => {
  const styles = useStyles();

  return (
    <View style={styles.row}>
      <Surface surface={surface} glass={glass} style={styles.round}>
        <Button label="Back" onPress={onBack}>
          <ChromeIcon name="back" />
        </Button>
      </Surface>
      {titles}
      <View style={styles.right}>
        {onCompose === undefined && onMore === undefined ? null : (
          <Surface surface={surface} glass={glass} style={styles.capsule}>
            {onCompose === undefined ? null : (
              <Button label="New session" onPress={onCompose}>
                <ChromeIcon name="compose" />
              </Button>
            )}
            {onMore === undefined ? null : (
              <Button label="More" onPress={onMore}>
                <ChromeIcon name="more" />
              </Button>
            )}
          </Surface>
        )}
      </View>
    </View>
  );
};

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
  const surface = useChromeSurface();
  const progress = useSharedValue(shown ? 1 : 0);

  useEffect(() => {
    progress.set(reduced ? (shown ? 1 : 0) : withTiming(shown ? 1 : 0, { duration: DURATION }));
  }, [shown, reduced, progress]);

  const motion = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: (progress.get() - 1) * LIFT }],
  }));

  const measure = (event: LayoutChangeEvent) => onHeight?.(event.nativeEvent.layout.height);
  const inline = arrangement === "pill";

  const glass: GlassEffectStyleConfig = {
    style: shown ? "regular" : "none",
    animate: !reduced,
    animationDuration: DURATION / 1000,
  };

  const arranged: Arranged = {
    surface,
    glass,
    titles: (
      <Titles
        title={title}
        leading={leading}
        subtitle={subtitle}
        inline={inline}
        surface={surface}
        glass={glass}
      />
    ),
    onBack,
    onCompose,
    onMore,
  };

  return (
    <Animated.View
      style={[styles.chrome, motion]}
      pointerEvents={shown ? "box-none" : "none"}
      onLayout={measure}
    >
      <EdgeFade colours={colours} surface={surface} />
      {inline ? <Pill {...arranged} /> : <Buttons {...arranged} />}
      {extras === undefined ? null : <View style={styles.extras}>{extras}</View>}
    </Animated.View>
  );
};

const BUTTON = 44;

const useStyles = themedStyles((colours) => ({
  chrome: { position: "absolute", top: 0, left: 0, right: 0, paddingBottom: 18 },
  fade: { position: "absolute", top: 0, left: 0, right: 0, bottom: -FADE_TAIL },
  fadeGlass: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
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
    alignItems: "center",
  },
  glyphButton: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  pressed: { transform: [{ scale: 0.97 }] },
  titles: { flex: 1, minWidth: 0, alignItems: "center", gap: 1 },
  titleCapsule: {
    maxWidth: "100%",
    minHeight: BUTTON,
    paddingHorizontal: 14,
    paddingVertical: 3,
    borderRadius: BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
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
