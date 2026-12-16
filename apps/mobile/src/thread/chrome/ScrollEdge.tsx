/**
 * The scroll edge behind floating chrome (ENG-1694): it fills its parent and fades `tail` points past
 * its bottom, so content scrolling under the chrome is blurred and tinted away, as iOS's bars do. On
 * glass it is Liquid Glass under a ground tint; elsewhere (Reduce Transparency included) solid ground.
 */
import { GlassView } from "expo-glass-effect";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { themedStyles, useReducedMotion, useTheme } from "../../theme/index.ts";
import { useChromeSurface } from "./useChromeSurface.ts";

/** The tint's alpha over glass, as a fraction; `styles.tint` carries it as hex. */
const TINT = 0.96;

/** How far the fade runs past the edge by default; a list insets its content by it too. */
export const SCROLL_EDGE_TAIL = 24;

const DURATION = 0.22;

/** How far the band's glass runs past the clip on every side, so its rim is never drawn. */
const RIM = 32;

export interface ScrollEdgeProps {
  /** Glass dissolves natively as the chrome hides, rather than fading with its parent. */
  readonly shown?: boolean;
  /** How far the fade runs past the parent's bottom edge, in points. */
  readonly tail?: number;
}

export const ScrollEdge = ({ shown = true, tail = SCROLL_EDGE_TAIL }: ScrollEdgeProps) => {
  const styles = useStyles();
  const { colours, scheme } = useTheme();
  const reduced = useReducedMotion();
  const glass = useChromeSurface() === "glass";

  return (
    <View style={styles.edge} pointerEvents="none" accessible={false}>
      {glass ? (
        // Oversized and clipped: Liquid Glass draws a rim at its edges, which would show as a line.
        <View style={styles.clip}>
          <GlassView
            style={styles.glass}
            glassEffectStyle={{
              style: shown ? "regular" : "none",
              animate: !reduced,
              animationDuration: DURATION,
            }}
            colorScheme={scheme}
            isInteractive={false}
          />
        </View>
      ) : null}
      <View style={glass ? styles.tint : styles.solid} />
      <Svg
        style={[styles.tail, { height: tail, bottom: -tail }]}
        width="100%"
        height="100%"
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id="scrollEdgeTail" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={colours.ground} stopOpacity={glass ? TINT : 1} />
            <Stop offset="1" stopColor={colours.ground} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#scrollEdgeTail)" />
      </Svg>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  edge: { ...StyleSheet.absoluteFill },
  clip: { ...StyleSheet.absoluteFill, overflow: "hidden" },
  glass: { position: "absolute", top: -RIM, left: -RIM, right: -RIM, bottom: -RIM },
  tint: { ...StyleSheet.absoluteFill, backgroundColor: `${colours.ground}f5` },
  solid: { ...StyleSheet.absoluteFill, backgroundColor: colours.ground },
  tail: { position: "absolute", left: 0, right: 0 },
}));
