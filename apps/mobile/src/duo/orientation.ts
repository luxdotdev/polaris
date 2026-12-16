/**
 * The app's resting orientation (ADR 0146): a window with a hinge turns with the device, every
 * other iPhone stays portrait as app.json's plugin starts it. Screens that unlock return to it.
 */
import { lockAsync, OrientationLock, unlockAsync } from "expo-screen-orientation";
import { currentLayoutMetrics } from "./layoutMetrics.tsx";

export const restOrientation = (): void => {
  void (currentLayoutMetrics()?.hasHinge === true
    ? unlockAsync()
    : lockAsync(OrientationLock.PORTRAIT_UP));
};
