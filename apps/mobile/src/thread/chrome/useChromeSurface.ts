/** The chrome's surface on this device, following Reduce Transparency live (ENG-1660). */
import { isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import { useSyncExternalStore } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { reduceTransparencyStore } from "./reduceTransparency.ts";
import { type ChromeSurface, chromeSurface } from "./surface.ts";

const ios = Platform.OS === "ios";

/** Read once: the native module answers the same for the life of the app. */
const built = {
  liquidGlass: ios && isLiquidGlassAvailable(),
  glassApi: ios && isGlassEffectAPIAvailable(),
};

const store = reduceTransparencyStore({
  read: () => AccessibilityInfo.isReduceTransparencyEnabled(),
  listen: (onChange) => {
    const subscription = AccessibilityInfo.addEventListener("reduceTransparencyChanged", onChange);

    return () => subscription.remove();
  },
});

export const useChromeSurface = (): ChromeSurface =>
  chromeSurface({
    platform: Platform.OS,
    ...built,
    reduceTransparency: useSyncExternalStore(store.subscribe, store.snapshot),
  });
