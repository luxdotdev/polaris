/**
 * A tab's own native stack (ADR 0145): its root under a large title that collapses as the screen's
 * scroll view moves, in the system's header.
 */
import { Stack } from "expo-router";
import type { ReactNode } from "react";

export const TabStack = ({
  title,
  children,
}: {
  /** The tab root's large title. */
  readonly title: string;
  /** Screens after the root, each a `Stack.Screen`. */
  readonly children?: ReactNode;
}) => (
  // Colours come from the router's theme (`src/app/_layout.tsx`).
  <Stack screenOptions={{ headerTransparent: true, headerShadowVisible: false }}>
    <Stack.Screen
      name="index"
      options={{ title, headerLargeTitleEnabled: true, headerLargeTitleShadowVisible: false }}
    />
    {children}
  </Stack>
);
