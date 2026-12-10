import { expect, mock, test } from "bun:test";
import type { ReactElement } from "react";

const Text = (): null => null;

const colours = new Proxy({}, { get: (_, key) => `colour:${String(key)}` });

// A mock.module of an already-mocked module keeps its first export set, so list every host.
void mock.module("react-native", () => ({
  ActivityIndicator: Text,
  Linking: { openURL: async () => undefined },
  Pressable: Text,
  ScrollView: Text,
  StyleSheet: { create: <T>(styles: T) => styles },
  Switch: Text,
  Text,
  View: Text,
}));

void mock.module("../theme/index.ts", () => ({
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
