/**
 * A tab root's ground and horizon (ENG-1693). The root's list must be its screen's first native
 * child, so the horizon goes over the list's foot beside a bottom tab bar (the root draws it) and
 * behind the list beside a rail or sidebar (`TabGround` draws it, under a see-through stack).
 */
import { ThemeProvider, useTheme as useRouterTheme } from "expo-router";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme";
import { type TabFoot, tabFootOf } from "./foot.ts";
import { Horizon, HORIZON_INSET } from "./index.tsx";

const OutsideBottom = createContext<number | null>(null);

const ShowBehind = createContext<((shown: boolean) => void) | null>(null);

/** Mounted above the tab bar: reads the window's bottom inset before a tab adds the bar's. */
export const TabFootProvider = ({ children }: { readonly children: ReactNode }) => (
  <OutsideBottom value={useSafeAreaInsets().bottom}>{children}</OutsideBottom>
);

/**
 * A tab root's foot; `scene` is false for a state that raises the horizon. Without the provider
 * it keeps the bottom tab bar's layout.
 */
export const useTabFoot = (scene: boolean): TabFoot => {
  const foot = tabFootOf({
    screenBottom: useSafeAreaInsets().bottom,
    windowBottom: useContext(OutsideBottom),
    scene,
    horizonInset: HORIZON_INSET,
  });

  const show = useContext(ShowBehind);
  const behind = foot.scene === "behind";

  useEffect(() => {
    show?.(behind);

    return () => show?.(false);
  }, [show, behind]);

  return foot;
};

/** Wraps a tab's stack: the ground, the horizon its root asks for behind it, a clear stack. */
export const TabGround = ({ children }: { readonly children: ReactNode }) => {
  const { colours } = useTheme();
  const router = useRouterTheme();
  const [behind, setBehind] = useState(false);

  // The stack paints its container and screens in the theme's background; the ground is here.
  const clear = useMemo(
    () => ({ ...router, colors: { ...router.colors, background: "transparent" } }),
    [router]
  );

  return (
    <View style={[styles.ground, { backgroundColor: colours.ground }]}>
      {behind ? <Horizon /> : null}
      <ShowBehind value={setBehind}>
        <ThemeProvider value={clear}>{children}</ThemeProvider>
      </ShowBehind>
    </View>
  );
};

const styles = StyleSheet.create({ ground: { flex: 1 } });
