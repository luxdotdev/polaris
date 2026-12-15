// Portions adapted from pingdotgg/t3code@9422b58c8e340a8db3316451be6dd67af7e23b96 (MIT)
// apps/mobile/src/native/native-layout-metrics.tsx and NativeLayoutObserver.ios.tsx (the first-metrics wait)
/**
 * The posture as React state, laid out from the window's metrics (ADR 0146), with `expo-hinge`'s
 * status only to tell a half fold. Until the first metrics arrive, or 1 s passes, it is not
 * ready. A development build launched with `-polarisDevPosture unfolded|halfFolded` fakes both.
 */
import { Schema } from "effect";
import { useHinge } from "expo-hinge";
import { createContext, useEffect, useMemo, useState } from "react";
import { Platform, Settings, useWindowDimensions } from "react-native";
import { FIRST_METRICS_TIMEOUT_MS, metricsObservable } from "./layoutMetrics.tsx";
import { restOrientation } from "./orientation.ts";
import {
  DevPosture,
  devPosture,
  type LayoutMetrics,
  occlusionsOf,
  type Posture,
  postureOf,
  type Rect,
} from "./posture.ts";

const launched = (): DevPosture | null => {
  if (!__DEV__ || Platform.OS !== "ios") return null;
  const value: unknown = Settings.get("polarisDevPosture");

  return Schema.is(DevPosture)(value) ? value : null;
};

const DEV_POSTURE = launched();

/** The window's occlusions, for every pane that pads itself off the safe area. */
export const OcclusionsContext = createContext<ReadonlyArray<Rect>>([]);

export interface PostureState {
  readonly posture: Posture;
  /** False while the first screen waits for the first metrics. */
  readonly ready: boolean;
  /** The sensor housings and the like the window reports, in window points. */
  readonly occlusions: ReadonlyArray<Rect>;
  /** Feeds `LayoutMetricsObserver`'s reports in. */
  readonly observe: (metrics: LayoutMetrics) => void;
}

const useFirstMetricsDeadline = (waiting: boolean) => {
  const [expired, setExpired] = useState(!metricsObservable);

  useEffect(() => {
    if (!waiting) return;
    const timeout = setTimeout(() => setExpired(true), FIRST_METRICS_TIMEOUT_MS);

    return () => clearTimeout(timeout);
  }, [waiting]);

  return expired;
};

export const usePosture = (): PostureState => {
  const [metrics, setMetrics] = useState<LayoutMetrics | null>(null);
  const hinge = useHinge();
  const { width, height } = useWindowDimensions();
  const expired = useFirstMetricsDeadline(metrics === null && DEV_POSTURE === null);

  const posture = useMemo(
    () =>
      DEV_POSTURE === null ? postureOf(metrics, hinge) : devPosture(DEV_POSTURE, { width, height }),
    [metrics, hinge, width, height]
  );

  const occlusions = useMemo(() => occlusionsOf(metrics), [metrics]);

  useEffect(() => {
    if (__DEV__ && metrics !== null)
      console.log(`POLARIS_POSTURE ${JSON.stringify({ posture: posture.kind, metrics, hinge })}`);
  }, [metrics, hinge, posture.kind]);

  const hasHinge = metrics?.hasHinge === true;

  // A window with a hinge turns with the device; every other iPhone stays portrait.
  useEffect(() => {
    if (hasHinge) restOrientation();
  }, [hasHinge]);

  return {
    posture,
    ready: DEV_POSTURE !== null || metrics !== null || expired,
    occlusions,
    observe: setMetrics,
  };
};
