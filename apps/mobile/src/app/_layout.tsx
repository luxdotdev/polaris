/**
 * The router's root (ADR 0145): a native stack whose first screen is the tabs, with every other
 * screen pushed over them, inside the app's shell (`src/App.tsx`).
 */
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { useMemo } from "react";
import { App } from "../App.tsx";
import { risesIn } from "../navigation/href.ts";
import { ROOT_SCREEN_OPTIONS, SETTINGS_PAGES, threadOptions } from "../navigation/presentation.ts";
import { isSheetParams, SHEET_ROUTE, sheets } from "../sheet/registry.ts";
import { sheetOptions } from "../sheet/SheetScreen.tsx";
import { useTheme } from "../theme/index.ts";

/** A link that opens a pushed screen at launch still has the tabs beneath it to go back to. */
export const unstable_settings = { anchor: "(tabs)" };

const Screens = () => {
  const { colours, scheme } = useTheme();

  // The system's chrome (headers, search, its keyboard) is drawn in the theme's scheme.
  const theme = useMemo(() => {
    const base = scheme === "light" ? DefaultTheme : DarkTheme;

    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colours.textStrong,
        background: colours.ground,
        card: colours.ground,
        text: colours.textStrong,
        border: colours.hairline,
      },
    };
  }, [colours, scheme]);

  return (
    <ThemeProvider value={theme}>
      <Stack screenOptions={ROOT_SCREEN_OPTIONS}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="thread/[hostId]/[sessionId]"
          options={({ route }) => threadOptions(risesIn(route.params))}
        />
        {SETTINGS_PAGES.map((page) => (
          <Stack.Screen key={page.name} {...page} />
        ))}
        <Stack.Screen
          name={SHEET_ROUTE}
          // Each sheet presents with its own detents, read from the FormSheet that opened it.
          options={({ route }) =>
            sheetOptions(
              sheets.get(isSheetParams(route.params) ? route.params.id : "")?.presentation,
              colours.panel
            )
          }
        />
      </Stack>
    </ThemeProvider>
  );
};

const RootLayout = () => (
  <App>
    <Screens />
  </App>
);

export default RootLayout;
