import { describe, expect, mock, test } from "bun:test";
import * as React from "react";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { Predicate } from "effect";
import type { ModelSheetContext, ModelSheetInput } from "../composer/useModelSheet.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { themes } from "../theme/appearance.ts";
import { session } from "./daemon.testing.ts";

const leaf = (): null => null;

const ModelSheet = (): null => null;

void mock.module("react", () => ({
  ...React,
  // The composer as it starts: unfocused, its control row not measured yet.
  useState: <T>(initial: T) => [initial, () => undefined],
  useRef: <T>(current: T) => ({ current }),
}));

void mock.module("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  StyleSheet: { create: <T>(styles: T) => styles },
  useWindowDimensions: () => ({ width: 700, height: 390, fontScale: 1 }),
}));

void mock.module("../composer/ControlRow.tsx", () => ({
  ContextRing: leaf,
  ModelChip: "ModelChip",
  SendButton: leaf,
  SubagentMoons: leaf,
}));

void mock.module("../composer/controls.tsx", () => ({
  AttachButton: leaf,
  AttachmentChips: leaf,
  MicButton: leaf,
}));

void mock.module("../composer/ModelSheet.tsx", () => ({ ModelSheet }));

void mock.module("../composer/usePastedImages.ts", () => ({ usePastedImages: () => "field" }));

void mock.module("../celestial", () => ({ Celestial: leaf, sessionCelestial: () => "moon" }));

void mock.module("../motion", () => ({ haptics: { send: leaf, stop: leaf } }));

void mock.module("./PendingRequests.tsx", () => ({ PendingRequests: leaf }));

void mock.module("./Row.tsx", () => ({ Diamond: leaf }));

void mock.module("../theme", () => ({ useTheme: () => ({ colours: themes.midnight }) }));

/** Every `setOpen` the chips asked for, in order. */
const opened: Array<boolean> = [];

const sheet: Pick<ModelSheetInput, "open" | "setOpen" | "harness" | "label"> = {
  open: true,
  setOpen: (open) => {
    opened.push(open);
  },
  harness: "claude",
  label: "Opus 5.5",
};

void mock.module("../composer/useModelSheet.ts", () => ({ useModelSheet: () => sheet }));

const { Composer } = await import("./Composer.tsx");

const LEAVES = new Set<unknown>([leaf, ModelSheet]);

interface Props {
  readonly children?: ReactNode;
  readonly onPress?: (() => void) | null;
  readonly accessibilityLabel?: string;
  readonly input?: unknown;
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
  capabilities: [],
  session: session(),
  turnInFlight: false,
  lastFinished: null,
};

const composer = (oneLine: boolean) =>
  Composer({
    mode: { kind: "send" },
    text: "",
    harness: "claude",
    model: "opus",
    workingSince: null,
    draftStatus: null,
    error: null,
    sheet: context,
    oneLine,
    onChange: () => undefined,
    onSend: () => undefined,
    onQueue: () => undefined,
    onStop: () => undefined,
  });

describe("the model sheet across the composer's layouts (MR-1c)", () => {
  test.each([
    ["resting", true],
    ["open", false],
  ])(
    "%s, its one sheet sits beside the layout, so a blur that rests it keeps the sheet",
    (_, one) => {
      const owned = childrenOf(render(composer(one)));
      const isSheet = (node: ReactNode) => isValidElement(node) && node.type === ModelSheet;

      expect(
        owned.filter(isSheet).map((node) => isValidElement<Props>(node) && node.props.input)
      ).toEqual([sheet]);

      const layout = expand(owned.filter((node) => !isSheet(node)));

      expect(elements(layout).filter(isSheet)).toEqual([]);

      opened.length = 0;

      const chip = elements(layout).find(
        (element) =>
          element.props.accessibilityLabel === "Model: Opus 5.5" ||
          (element.type === "ModelChip" && element.props.onPress != null)
      );

      chip?.props.onPress?.();
      expect(opened).toEqual([true]);
    }
  );
});
