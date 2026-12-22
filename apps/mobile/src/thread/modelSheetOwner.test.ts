import { describe, expect, mock, test } from "bun:test";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { Predicate } from "effect";
import type { ModelSheetContext } from "../composer/useModelSheet.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import * as celestialCells from "@polaris/ui/celestial";
import * as appearance from "../theme/appearance.ts";
import { type MobileColours, themes } from "../theme/appearance.ts";
import { fakeReact, mount } from "../newSession/hookHarness.testing.ts";
import { sheetStubs } from "../sheet/sheetStubs.testing.ts";
import { session } from "./daemon.testing.ts";

const leaf = (): null => null;

// The same fake as the other hook tests, so a shared run links one `react`.
void mock.module("react", () => fakeReact);

// A mock.module of an already-mocked module keeps its first export set, so list every host.
void mock.module("react-native", () => ({
  Settings: { get: () => undefined },
  ActivityIndicator: "ActivityIndicator",
  Keyboard: { dismiss: () => undefined },
  Linking: { openURL: async () => undefined },
  Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
  Switch: "Switch",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 700, height: 390, fontScale: 1, scale: 3 }),
}));

// Module mocks outlive this file in a single-process run: each one names every export.
void mock.module("../composer/ControlRow.tsx", () => ({
  Chevron: leaf,
  ContextRing: leaf,
  ModelChip: "ModelChip",
  QuietChip: leaf,
  SendButton: leaf,
  SubagentMoons: leaf,
}));

void mock.module("../composer/controls.tsx", () => ({
  AttachButton: leaf,
  AttachmentChips: leaf,
  MicButton: leaf,
}));

void mock.module("../sheet", () => sheetStubs);

void mock.module("../composer/usePastedImages.ts", () => ({ usePastedImages: () => "field" }));

void mock.module("../celestial", () => ({ ...celestialCells, Celestial: leaf }));

void mock.module("../motion", () => ({ haptics: { send: leaf, stop: leaf } }));

void mock.module("./PendingRequests.tsx", () => ({ PendingRequests: leaf }));

void mock.module("./Row.tsx", () => ({ Diamond: leaf, Row: leaf }));

void mock.module("../theme", () => ({
  ...appearance,
  ThemeProvider: leaf,
  themedStyles:
    <T>(factory: (colours: MobileColours) => T) =>
    () =>
      factory(themes.midnight),
  useMotionPreference: () => "system",
  useReducedMotion: () => false,
  useTheme: () => ({ colours: themes.midnight }),
}));

void mock.module("../composer/useModelSheet.ts", () => ({
  sheetContextOf: () => {
    throw new Error("sheetContextOf is mocked by modelSheetOwner.test.ts");
  },
  // The sheet's own state, where the composer keeps it: its open flag.
  useModelSheet: () => {
    const [open, setOpen] = fakeReact.useState(false);

    return { open, setOpen, harness: "claude", label: "Opus 5.5" };
  },
}));

const { Composer } = await import("./Composer.tsx");

// The real one, never rendered: a mock of it would outlive this file and empty later sheets.
const { ModelSheet } = await import("../composer/ModelSheet.tsx");

const LEAVES = new Set<unknown>([leaf, ModelSheet]);

interface Props {
  readonly children?: ReactNode;
  readonly onPress?: (() => void) | null;
  readonly accessibilityLabel?: string;
  readonly input?: { readonly open: boolean };
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
}

/** What one component renders, its children left as elements; mocks stay as they are. */
const render = (node: ReactNode): ReactNode => {
  if (!isValidElement<Props>(node) || !Predicate.isFunction(node.type) || LEAVES.has(node.type))
    return node;

  // SAFETY: the composer's own components are plain function components of their props.
  const component = node.type as (props: Props) => ReactNode;

  return component(node.props);
};

/** The tree with every one of the composer's own components rendered in place. */
const expand = (node: ReactNode): ReactNode => {
  if (Array.isArray(node)) return node.map(expand);

  const rendered = render(node);

  if (rendered !== node) return expand(rendered);

  if (!isValidElement<Props>(node)) return node;

  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
};

const elements = (node: ReactNode): ReadonlyArray<ReactElement<Props>> => {
  if (Array.isArray(node)) return node.flatMap(elements);

  if (!isValidElement<Props>(node)) return [];

  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
};

const childrenOf = (node: ReactNode): ReadonlyArray<ReactNode> =>
  isValidElement<Props>(node) ? Children.toArray(node.props.children) : [];

const context: ModelSheetContext = {
  hostId: "h-1",
  // SAFETY: the composer reads only whether there is a connection; useModelSheet is mocked.
  connection: {} as HostConnection,
  epoch: 1,
  capabilities: [],
  session: session(),
  turnInFlight: false,
  lastFinished: null,
};

const isSheet = (node: ReactNode) => isValidElement(node) && node.type === ModelSheet;

/** The folded-landscape composer: the sheets its top level owns, and its layout expanded. */
const mounted = () =>
  mount(() => {
    const owned = childrenOf(
      render(
        Composer({
          mode: { kind: "send" },
          text: "",
          harness: "claude",
          model: "opus",
          workingSince: null,
          draftStatus: null,
          error: null,
          sheet: context,
          oneLine: true,
          onChange: () => undefined,
          onSend: () => undefined,
          onQueue: () => undefined,
          onStop: () => undefined,
        })
      )
    );

    return {
      sheets: owned.flatMap((node) => (isValidElement<Props>(node) && isSheet(node) ? [node] : [])),
      layout: elements(expand(owned.filter((node) => !isSheet(node)))),
    };
  });

const field = (layout: ReadonlyArray<ReactElement<Props>>) => {
  const input = layout.find((element) => element.type === "TextInput");

  if (input === undefined) throw new Error("no field");

  return input.props;
};

describe("the model sheet across the composer's layouts (MR-1c)", () => {
  test("opened from the focused composer, it stays open when Keyboard.dismiss blurs the field", () => {
    const composer = mounted();

    field(composer.current().layout).onFocus?.();

    const chip = composer
      .current()
      .layout.find((element) => element.type === "ModelChip" && element.props.onPress != null);

    chip?.props.onPress?.();
    expect(composer.current().sheets.map((sheet) => sheet.props.input?.open)).toEqual([true]);

    // The sheet dismisses the keyboard; the field blurs and the composer rests on one line.
    field(composer.current().layout).onBlur?.();

    const rested = composer.current();

    expect(rested.layout.some((element) => element.type === "ModelChip")).toBe(false);
    expect(rested.layout.filter(isSheet)).toEqual([]);
    expect(rested.sheets.map((sheet) => sheet.props.input?.open)).toEqual([true]);
  });
});
