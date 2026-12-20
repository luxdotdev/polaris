// Portions adapted from pingdotgg/t3code@9422b58c8e340a8db3316451be6dd67af7e23b96 (MIT)
// apps/mobile/src/native/native-layout-metrics.tsx and NativeLayoutObserver.ios.tsx
/**
 * The window's metrics from `modules/polaris-hinge`'s full-screen view (ADR 0146). Builds
 * without the view report nothing, and the shell stops waiting for them at once.
 */
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { Option } from "effect";
import { StyleSheet, type ViewProps } from "react-native";
import { decodeMetrics, type LayoutMetrics } from "./posture.ts";

/** How long the first screen waits for the first metrics before laying out without them. */
export const FIRST_METRICS_TIMEOUT_MS = 1000;

interface ObserverProps extends ViewProps {
  readonly onMetricsChange?: (event: { readonly nativeEvent: unknown }) => void;
}

const resolveObserver = () => {
  const module = requireOptionalNativeModule<{
    readonly ViewPrototypes?: { readonly PolarisHinge_LayoutMetrics?: object };
  }>("PolarisHinge");

  if (module?.ViewPrototypes?.PolarisHinge_LayoutMetrics === undefined) return null;

  return requireNativeView<ObserverProps>("PolarisHinge", "LayoutMetrics");
};

const Observer = resolveObserver();

/** Whether this build can report metrics at all; when not, nobody waits for them. */
export const metricsObservable = Observer !== null;

// The latest metrics outside React, for decisions made away from the shell (orientation).
let latest: LayoutMetrics | null = null;

export const currentLayoutMetrics = (): LayoutMetrics | null => latest;

/** Fills the window, takes no touches, and reports each change in the metrics. */
export const LayoutMetricsObserver = ({
  onChange,
}: {
  readonly onChange: (metrics: LayoutMetrics) => void;
}) =>
  Observer === null ? null : (
    <Observer
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onMetricsChange={(event) => {
        const metrics = Option.getOrNull(decodeMetrics(event.nativeEvent));

        if (metrics === null) return;
        latest = metrics;
        onChange(metrics);
      }}
    />
  );
