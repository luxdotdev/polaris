import { expect, test } from "bun:test";
import { createElement, isValidElement, type ReactNode } from "react";
import { expand, mockNative, texts } from "../../settings/telemetry/render.testing.ts";

mockNative();

const { ReviewFrame } = await import("./Frame.tsx");

const label = (text: string) => createElement("Text", null, text);

const childrenOf = (node: ReactNode): ReadonlyArray<ReactNode> =>
  isValidElement<{ readonly children?: ReactNode }>(node) ? [node.props.children].flat() : [];

test("the action bar floats in a box the keyboard shrinks, not in the keyboard view itself", () => {
  const tree = expand(
    createElement(
      ReviewFrame,
      {
        style: [],
        windowTop: 64,
        header: label("header"),
        body: label("body"),
        bar: label("bar"),
      },
      label("file viewer")
    )
  );

  const holder = childrenOf(tree).find((child) => texts(child).includes("bar"));

  expect(tree).toMatchObject({
    type: "KeyboardAvoidingView",
    props: { behavior: "padding", keyboardVerticalOffset: 64 },
  });

  expect(holder).toMatchObject({ type: "View", props: { style: { flex: 1 } } });
  expect(texts(holder)).toEqual(["body", "bar"]);
});
