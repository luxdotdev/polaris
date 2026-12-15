/**
 * The posture as React state, laid out from the window's metrics (ADR 0146), with `expo-hinge`'s
 * status only to tell a half fold. Until the first metrics arrive, or 1 s passes, it is not
 * ready. A development build launched with `-polarisDevPosture unfolded|halfFolded` fakes both.
 */
import { Schema } from "effect";
import { useHinge } from "expo-hinge";
import { useEffect, useMemo, useState } from "react";
import { Platform, Settings, useWindowDimensions } from "react-native";
import { FIRST_METRICS_TIMEOUT_MS, metricsObservable } from "./layoutMetrics.tsx";
import { restOrientation } from "./orientation.ts";
import { DevPosture, devReport, type LayoutMetrics, type Posture, postureOf } from "./posture.ts";

const launched = (): DevPosture | null => {
  if (!__DEV__ || Platform.OS !== "ios") return null;
  const value: unknown = Settings.get("polarisDevPosture");

  return Schema.is(DevPosture)(value) ? value : null;
};

const DEV_POSTURE = launched();

export interface PostureState {
  readonly posture: Posture;
  /** False while the first screen waits for the first metrics. */
  readonly ready: boolean;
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

  const posture = useMemo(() => {
    if (DEV_POSTURE !== null) {
      const dev = devReport(DEV_POSTURE, { width, height });

      return postureOf(dev.metrics, dev.hinge);
    }

    return postureOf(metrics, hinge);
  }, [metrics, hinge, width, height]);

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
    observe: setMetrics,
  };
};
