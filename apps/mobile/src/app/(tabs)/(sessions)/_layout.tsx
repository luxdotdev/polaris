/**
 * The Sessions tab's stack on the ground. With the tabs in a rail or sidebar the horizon is drawn
 * here, under a see-through stack, so the list scrolls over it to the foot (ENG-1693).
 */
import { ThemeProvider, useTheme as useRouterTheme } from "expo-router";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useHomeFoot } from "../../../home/ui/tabFoot.tsx";
import { Horizon } from "../../../horizon/index.tsx";
import { TabStack } from "../../../navigation/TabStack.tsx";
import { useTheme } from "../../../theme/index.ts";

const SessionsLayout = () => {
  const { colours } = useTheme();
  const router = useRouterTheme();
  const behind = useHomeFoot(true).scene === "behind";

  // The stack paints its container and screens in the theme's background; the ground is here.
  const clear = useMemo(
    () => ({ ...router, colors: { ...router.colors, background: "transparent" } }),
    [router]
  );

  return (
    <View style={[styles.ground, { backgroundColor: colours.ground }]}>
      {behind ? <Horizon /> : null}
      <ThemeProvider value={clear}>
        <TabStack title="Sessions" />
      </ThemeProvider>
    </View>
  );
};

const styles = StyleSheet.create({ ground: { flex: 1 } });

export default SessionsLayout;
