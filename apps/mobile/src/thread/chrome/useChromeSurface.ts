/** The chrome's surface on this device, following Reduce Transparency live (ENG-1660). */
import { isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { type ChromeSurface, chromeSurface } from "./surface.ts";

const ios = Platform.OS === "ios";

/** Read once: the native module answers the same for the life of the app. */
const built = {
  liquidGlass: ios && isLiquidGlassAvailable(),
  glassApi: ios && isGlassEffectAPIAvailable(),
};

const useReduceTransparency = (): boolean => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let live = true;

    void AccessibilityInfo.isReduceTransparencyEnabled().then((value) => {
      if (live) setEnabled(value);
    });

    const subscription = AccessibilityInfo.addEventListener(
      "reduceTransparencyChanged",
      setEnabled
    );

    return () => {
      live = false;
      subscription.remove();
    };
  }, []);

  return enabled;
};

export const useChromeSurface = (): ChromeSurface =>
  chromeSurface({ platform: Platform.OS, ...built, reduceTransparency: useReduceTransparency() });
