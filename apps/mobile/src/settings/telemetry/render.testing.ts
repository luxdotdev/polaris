/**
 * Renders a component to its host element tree without a native renderer: React Native's views are
 * strings (`runtime/native.preload.ts`), and every function component is called in place.
 */
import { Predicate } from "effect";
import { Children, type Context, isValidElement, type ReactElement, type ReactNode } from "react";
import { rendered } from "../../hookHarness.testing.ts";
import { FormSheet } from "../../sheet/FormSheet.tsx";

interface Props {
  readonly children?: ReactNode;
  readonly onPress?: () => void;
  readonly value?: object;
}

type Provided = Context<object | undefined> & { _currentValue: object | undefined };

/** react 19.3.0 (pinned): a Provider's element type is the context itself. */
type ProviderElement = ReactElement<Props> & { readonly type: Provided };

/** A Provider's children, walked while its context holds its value. */
export const provided = <T>(element: ProviderElement, walk: () => T): T => {
  const context = element.type;
  const outer = context._currentValue;

  context._currentValue = element.props.value;

  try {
    return walk();
  } finally {
    context._currentValue = outer;
  }
};

export const isProvider = (element: ReactElement<Props>): element is ProviderElement =>
  Predicate.hasProperty(element.type, "_currentValue");

const walk = (node: ReactNode): ReactNode => {
  if (Array.isArray(node)) return node.map(walk);

  if (!isValidElement<Props>(node)) return node;

  // The real one presents through the router and renders nothing; its content is what's on screen.
  if (node.type === FormSheet)
    return { ...node, props: { ...node.props, children: walk(node.props.children) } };

  if (isProvider(node)) return provided(node, () => walk(node.props.children));

  // A `memo` component is an object around the function it renders with.
  const component = Predicate.hasProperty(node.type, "type") ? node.type.type : node.type;

  if (Predicate.isFunction(component)) {
    // SAFETY: the components under test are plain function components of these props.
    const render = component as (props: Props) => ReactNode;

    return walk(render(node.props));
  }

  return { ...node, props: { ...node.props, children: walk(node.props.children) } };
};

/** The tree with every function component expanded into what it renders. */
export const expand = (node: ReactNode): ReactNode => rendered(() => walk(node));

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
