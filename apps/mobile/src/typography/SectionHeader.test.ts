import { expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import * as appearance from "../theme/appearance.ts";

const Text = (): null => null;

const colours = appearance.themes.midnight;

// A mock.module of an already-mocked module keeps its first export set, so list every host.
void mock.module("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: () => undefined },
  Settings: { get: () => undefined },
  ActivityIndicator: Text,
  Keyboard: { dismiss: () => undefined },
  Linking: { openURL: async () => undefined },
  Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
  Pressable: Text,
  ScrollView: Text,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  Switch: Text,
  Text,
  TextInput: Text,
  View: Text,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));

// Module mocks outlive this file in a single-process run: this one names every export.
void mock.module("../theme/index.ts", () => ({
  ...appearance,
  ThemeProvider: Text,
  useMotionPreference: () => ["system", () => undefined],
  useReducedMotion: () => false,
  themedStyles:
    <T>(factory: (c: typeof colours) => T) =>
    () =>
      factory(colours),
  useTheme: () => ({ colours }),
}));

const { SectionHeader } = await import("./SectionHeader.tsx");

interface Rendered {
  readonly accessibilityRole?: string;
  readonly numberOfLines?: number;
  readonly ellipsizeMode?: string;
}

const render = (props: Parameters<typeof SectionHeader>[0]): Rendered =>
  // SAFETY: SectionHeader returns one Text element whose props are these.
  (SectionHeader(props) as ReactElement<Rendered>).props;

test("a truncated header keeps its tail when asked to ellipsize in the middle", () => {
  const props = render({
    children: "build-host-eu-west-2",
    numberOfLines: 1,
    ellipsizeMode: "middle",
  });

  expect(props.numberOfLines).toBe(1);
  expect(props.ellipsizeMode).toBe("middle");
  expect(props.accessibilityRole).toBe("header");
});
