import "./src/sodium/webCrypto.ts";
import { Predicate } from "effect";
import { registerRootComponent } from "expo";
// The router's root over `src/app` (ADR 0145); `src/app/_layout.tsx` draws the app's shell.
import { App } from "expo-router/build/qualified-entry";
import { celestialPreviewRoot } from "./src/celestial/dev.tsx";
import { diffPreviewRoot } from "./src/diff/dev.tsx";
import { diffBenchRoot } from "./src/review/dev.tsx";
import { reviewPreviewRoot } from "./src/review/ReviewView/dev.tsx";
import { runNativeProbe } from "./src/runtime/nativeProbe.ts";

registerRootComponent(
  diffBenchRoot() ?? celestialPreviewRoot() ?? diffPreviewRoot() ?? reviewPreviewRoot() ?? App
);

// scripts/simulatorCheck.ts sets this ("1", or a link string to link with); read whole for Expo.
const nativeCheck: unknown = process.env.EXPO_PUBLIC_POLARIS_NATIVE_CHECK;

if (__DEV__ && Predicate.isString(nativeCheck))
  void runNativeProbe(nativeCheck === "1" ? null : nativeCheck);
