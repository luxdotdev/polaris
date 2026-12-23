import { describe, expect, mock, test } from "bun:test";
import * as celestialCells from "@polaris/ui/celestial";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { SessionId } from "@polaris/protocol";
import { rememberStopsSubagents } from "../composer/modelNames.ts";
import { mount } from "../hookHarness.testing.ts";
import { type MobileColours, themes } from "../theme/appearance.ts";
import type { MenuAction } from "../menus/model.ts";
import type { SubagentLine } from "./subagents.ts";
import { subagentRowStyles } from "./subagentRowStyles.ts";

const Pressable = (): null => null;

const Text = (): null => null;

const View = (): null => null;

const Celestial = (): null => null;

const Markdown = (): null => null;

const MarkdownLine = (): null => null;

// A mock.module of an already-mocked module keeps its first export set, so list every host.
void mock.module("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: () => undefined },
  Settings: { get: () => undefined },
  ActivityIndicator: View,
  Keyboard: { dismiss: () => undefined },
  Linking: { openURL: async () => undefined },
  Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
  Pressable,
  ScrollView: View,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  Switch: View,
  Text,
  TextInput: Text,
  View,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));

// The real cells, so later files in the same run still find every export; only the drawing is stubbed.
void mock.module("../celestial", () => ({
  ...celestialCells,
  Celestial,
  subagentMoon: (index: number) => index,
}));

void mock.module("../markdown/index.ts", () => ({ Markdown, MarkdownLine }));

void mock.module("../theme/index.ts", () => ({
  themedStyles:
    <T>(factory: (c: MobileColours) => T) =>
    () =>
      factory(themes.midnight),
  useTheme: () => ({ colours: themes.midnight }),
}));

const { SubagentActions, SubagentRow } = await import("./SubagentRow.tsx");

interface Props {
  readonly children?: ReactNode;
  readonly working?: boolean;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly spoken?: string;
  readonly accessibilityRole?: string;
  readonly accessibilityState?: { readonly expanded?: boolean };
}

/** Every element under `node`, depth first. */
const elements = (node: ReactNode): ReadonlyArray<ReactElement<Props>> => {
  if (!isValidElement<Props>(node)) return [];

  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
};

/** The words of every Text under `node`. */
const textOf = (node: ReactNode): string =>
  elements(node)
    .filter((element) => element.type === Text)
    .map((element) => {
      // SAFETY: the row's Text elements each hold one string.
      const words = element.props.children as string;

      return words;
    })
    .join("");

const line = (fields: Partial<SubagentLine> = {}): SubagentLine => ({
  id: "sa-1",
  name: "neon",
  title: "Audit the tokenizer",
  model: null,
  harness: "codex",
  session: null,
  status: "completed",
  state: "done",
  report: "See [the spec](https://example.com/spec) for the trailing `\\r`.",
  moon: 0,
  ...fields,
});

/** The row as mounted; `open` presses its own button first. */
const render = (subagent: SubagentLine, away = false, open = false) => {
  const row = mount(() =>
    elements(SubagentRow({ line: subagent, hostId: "h1", parentHarness: "codex", away }))
  );

  if (open)
    row
      .current()
      .find((element) => element.type === Pressable)
      ?.props.onPress?.();

  return row.current();
};

describe("a Subagent's row", () => {
  test.each([
    [false, true],
    [true, false],
  ])("away %p: a working moon animates %p", (away, animates) => {
    const moon = render(line({ status: "working", state: "working", report: null }), away).find(
      (element) => element.type === Celestial
    );

    expect(moon?.props.working).toBe(animates);
  });

  test.each([
    [false, "Show full report", MarkdownLine],
    [true, "Show less", Markdown],
  ] as const)(
    "open %p: its own button says %p, apart from the report's links",
    (open, label, shown) => {
      const tree = render(line(), false, open);
      const buttons = tree.filter((element) => element.type === Pressable);

      expect(buttons.map((button) => textOf(button))).toEqual([label]);
      expect(buttons[0]?.props.accessibilityState).toEqual({ expanded: open });
      expect(buttons.flatMap((button) => elements(button)).some((e) => e.type === shown)).toBe(
        false
      );
      expect(tree.some((element) => element.type === shown)).toBe(true);
    }
  );
});

const CHILD = SessionId.make("child");

const working = (session: SessionId | null) =>
  line({ status: "working", state: "working", report: null, session });

/** The row's buttons as mounted under a parent on `hostId`, and what pressing them asks for. */
const actionsOf = (
  subagent: SubagentLine,
  hostId: string,
  fields: { readonly away?: boolean; readonly teammate?: boolean; readonly caughtUp?: boolean } = {}
) => {
  const asked: Array<MenuAction> = [];

  const row = mount(() =>
    elements(
      SubagentActions({
        line: subagent,
        hostId,
        parent: {
          sessionId: "s1",
          harness: "claude",
          stopsSubagents: true,
          caughtUp: fields.caughtUp ?? true,
        },
        teammate: fields.teammate ?? false,
        away: fields.away ?? false,
        onAction: (action) => void asked.push(action),
      })
    )
  );

  const buttons = () =>
    row.current().flatMap(({ props }) => (props.label === undefined ? [] : [props]));

  return {
    asked,
    spoken: () => buttons().map((b) => b.spoken),
    labels: () => buttons().map((b) => (b.disabled === true ? `${b.label} (off)` : b.label)),
    press: (label: string) =>
      buttons()
        .find((b) => b.label === label)
        ?.onPress?.(),
  };
};

describe("Open and Stop on a Subagent", () => {
  test("a Polaris Subagent opens its own thread and stops there", () => {
    const row = actionsOf(working(CHILD), "h-polaris");

    expect(row.labels()).toEqual(["Open", "Stop"]);
    row.press("Open");
    row.press("Stop");

    expect(row.asked).toEqual([
      { kind: "open-session", hostId: "h-polaris", sessionId: CHILD },
      {
        kind: "stop-subagent",
        hostId: "h-polaris",
        sessionId: "s1",
        subagentId: "sa-1",
        child: CHILD,
      },
    ]);
  });

  test("a Harness's Subagent has Stop once its Harness says it can, on the row already drawn", () => {
    const row = actionsOf(working(null), "h-harness");

    expect(row.labels()).toEqual([]);
    rememberStopsSubagents("h-harness", "claude", true);
    expect(row.labels()).toEqual(["Stop"]);
  });

  test("just after a reconnect Stop waits for the thread to catch up, and says so", () => {
    const row = actionsOf(working(CHILD), "h1", { caughtUp: false });

    expect(row.labels()).toEqual(["Open", "Stop (off)"]);
    expect(row.spoken()[1]).toBe("Stop neon: Catching up on its transcript…");
  });

  test("finished it only opens; away Stop is off; a Teammate gets neither", () => {
    expect(actionsOf(line({ session: CHILD }), "h1").labels()).toEqual(["Open"]);
    expect(actionsOf(working(CHILD), "h1", { away: true }).labels()).toEqual([
      "Open",
      "Stop (off)",
    ]);
    expect(actionsOf(working(CHILD), "h1", { teammate: true }).labels()).toEqual([]);
  });
});

const channel = (value: number) => {
  const normalized = value / 255;

  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
};

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((start) => Number.parseInt(hex.slice(start, start + 2), 16))
    .map(channel);

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (foreground: string, background: string) => {
  const [high = 0, low = 0] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);

  return (high + 0.05) / (low + 0.05);
};

describe("a Subagent row's labels on its well", () => {
  test.each(Object.entries(themes))("%s: every label keeps 4.5:1", (_theme, colours) => {
    const styles = subagentRowStyles(colours);

    for (const label of [
      styles.state,
      styles.failed,
      styles.place,
      styles.title,
      styles.toggleText,
      styles.live,
    ])
      expect(contrast(label.color, styles.well.backgroundColor)).toBeGreaterThanOrEqual(4.5);
  });
});
