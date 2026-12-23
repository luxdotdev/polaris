/**
 * Renders a component to its host element tree without a native renderer: React Native's views are
 * mocked as strings, and every function component (hook-free past `useStyles`) is called in place.
 */
import { mock } from "bun:test";
import { Predicate } from "effect";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import type { MobileColours } from "../../theme/appearance.ts";

interface Props {
  readonly children?: ReactNode;
  readonly onPress?: () => void;
}

const HOSTS = [
  "View",
  "Text",
  "TextInput",
  "Pressable",
  "ScrollView",
  "Switch",
  "ActivityIndicator",
  "KeyboardAvoidingView",
] as const;

// SAFETY: the styles only read colour names off it, and each one answers with a string.
const colours = new Proxy({}, { get: (_, key) => `colour:${String(key)}` }) as MobileColours;

/** Mocks React Native and the theme; call before importing the component under test. */
export const mockNative = (
  palette: () => MobileColours = () => colours,
  setting: (key: string) => string | undefined = () => undefined
) => {
  void mock.module("react-native-svg", () => ({
    default: "Svg",
    Path: "Path",
    Circle: "Circle",
    Defs: "Defs",
    LinearGradient: "Gradient",
    Rect: "Rect",
    Stop: "Stop",
  }));
  void mock.module("react-native", () => ({
    AccessibilityInfo: { announceForAccessibility: () => undefined },
    ...Object.fromEntries(HOSTS.map((name) => [name, name])),
    Settings: { get: setting },
    Keyboard: { dismiss: () => undefined },
    Linking: { openURL: async () => undefined },
    Platform: { OS: "ios", select: <T>(o: { ios?: T }) => o.ios },
    StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  }));
  void mock.module("../../theme/index.ts", () => ({
    themedStyles:
      <T>(factory: (c: MobileColours) => T) =>
      () =>
        factory(palette()),
    useTheme: () => ({ colours: palette() }),
  }));
};

/** The tree with every function component expanded into what it renders. */
export const expand = (node: ReactNode): ReactNode => {
  if (Array.isArray(node)) return node.map(expand);

  if (!isValidElement<Props>(node)) return node;

  // A `memo` component is an object around the function it renders with.
  const component = Predicate.hasProperty(node.type, "type") ? node.type.type : node.type;

  if (Predicate.isFunction(component)) {
    // SAFETY: the components under test are plain function components of these props.
    const render = component as (props: Props) => ReactNode;

    return expand(render(node.props));
  }

  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
};

const elements = (node: ReactNode): ReadonlyArray<ReactElement<Props>> => {
  if (Array.isArray(node)) return node.flatMap(elements);

  if (!isValidElement<Props>(node)) return [];

  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
};

const textOf = (node: ReactNode): string => {
  if (Predicate.isString(node) || Predicate.isNumber(node)) return String(node);

  if (Array.isArray(node)) return node.map(textOf).join("");

  return isValidElement<Props>(node) ? textOf(node.props.children) : "";
};

/** Every Text's words, in order. */
export const texts = (tree: ReactNode): ReadonlyArray<string> =>
  elements(tree)
    .filter((element) => element.type === "Text")
    .map((element) => textOf(element.props.children));

/** Presses the button whose words are `label`; throws when there is none. */
export const press = (tree: ReactNode, label: string): void => {
  const button = elements(tree).find(
    (element) => element.type === "Pressable" && textOf(element.props.children) === label
  );

  if (button?.props.onPress === undefined) throw new Error(`no button "${label}"`);
  button.props.onPress();
};
