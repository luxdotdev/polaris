/**
 * The horizon (DESIGN.md, Mobile chrome redesign): the theme's foot scene, the Desktop App's window
 * foot, at a top-level screen's foot, one image pixel to a device pixel, fading in over its top so
 * the content scrolling behind fades out. Static: no timers, no time-of-day lighting.
 */
import {
  Dimensions,
  Image,
  type ImageSourcePropType,
  PixelRatio,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Defs, Image as SvgImage, LinearGradient, Mask, Rect, Stop } from "react-native-svg";
import dawnFoot from "../../../../design/assets/scenes/scene-dawn-foot.png";
import midnightFoot from "../../../../design/assets/scenes/scene-midnight-foot.png";
import nightFoot from "../../../../design/assets/scenes/scene-night-foot.png";
import { type ThemeName, useTheme } from "../theme";
import { footFrame, footLayout, HORIZON_HEIGHT, previewTop } from "./scene.ts";

export { HORIZON_HEIGHT } from "./scene.ts";

/** Light draws the Desktop App's dawn scene, Moonlit its night scene, Midnight its midnight scene. */
export const FOOT_SCENES: Readonly<Record<ThemeName, ImageSourcePropType>> = {
  light: dawnFoot,
  midnight: midnightFoot,
  moonlit: nightFoot,
};

const deviceLayout = footLayout(Dimensions.get("window").width, PixelRatio.get());

/** Where the highest hill's top falls in the horizon's box on this iPhone. */
export const RIDGE_TOP = deviceLayout.ridgeTop;

/** How far above the foot the scene starts to show: a list that ends here never runs under it. */
export const HORIZON_CLEAR = Math.ceil(HORIZON_HEIGHT - deviceLayout.fadeTop);

/** Scroll content's bottom padding: MX-C rests the last row 140pt up, clear of the tab pill and hills. */
export const HORIZON_INSET = 140;

/** The scene alone, absolutely placed at its parent's foot; it takes no touches. */
export const Horizon = () => {
  const { width } = useWindowDimensions();
  const { name } = useTheme();
  const foot = footLayout(width, PixelRatio.get());

  return (
    <View pointerEvents="none" style={[styles.horizon, { width }]}>
      <Svg width={width} height={HORIZON_HEIGHT}>
        <Defs>
          <LinearGradient
            id="hz-fade"
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1={foot.fadeTop}
            x2="0"
            y2={foot.fadeBottom}
          >
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity={0} />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity={1} />
          </LinearGradient>
          <Mask
            id="hz-mask"
            maskUnits="userSpaceOnUse"
            x={0}
            y={0}
            width={width}
            height={HORIZON_HEIGHT}
          >
            <Rect width={width} height={HORIZON_HEIGHT} fill="url(#hz-fade)" />
          </Mask>
        </Defs>
        <SvgImage
          href={FOOT_SCENES[name]}
          x={foot.left}
          y={foot.top}
          width={foot.width}
          height={foot.height}
          preserveAspectRatio="none"
          mask="url(#hz-mask)"
        />
      </Svg>
    </View>
  );
};

export interface FootSceneProps {
  readonly theme: ThemeName;
  /** The parent's size, in points. */
  readonly width: number;
  readonly height: number;
  /** How far down the parent the highest hill stands. */
  readonly sky: number;
}

/**
 * A theme's foot scene filling its parent, centred, one image pixel to a device pixel; its colours
 * are that theme's whichever theme is active.
 */
export const FootScene = ({ theme, width, height, sky }: FootSceneProps) => {
  const ratio = PixelRatio.get();
  const frame = footFrame(width, ratio);
  const top = previewTop(frame, ratio, height, sky);

  return (
    <Image
      source={FOOT_SCENES[theme]}
      resizeMode="stretch"
      style={[styles.scene, { left: frame.left, top, width: frame.width, height: frame.height }]}
    />
  );
};

const styles = StyleSheet.create({
  horizon: { position: "absolute", left: 0, bottom: 0, height: HORIZON_HEIGHT, overflow: "hidden" },
  scene: { position: "absolute" },
});
