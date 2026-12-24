import { expect, test } from "bun:test";
import { Predicate } from "effect";
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { expand, mockNative, texts } from "../settings/telemetry/render.testing.ts";

mockNative();

const { StatusFooter, StatusItem } = await import("./parts.tsx");

interface Props {
  readonly children?: ReactNode;
  readonly style?: unknown;
}

const NOTE = "answer when it's back";

const HOST = "attic-rpi reconnecting";

const holdsBoth = (node: ReactNode): node is ReactElement<Props> =>
  isValidElement<Props>(node) && [NOTE, HOST].every((words) => texts(node).includes(words));

/** The innermost view that holds both the note and the Host. */
const shared = (node: ReactElement<Props>): ReactElement<Props> => {
  const inner = Children.toArray(node.props.children).find(holdsBoth);

  return inner === undefined ? node : shared(inner);
};

const isRow = ({ props }: ReactElement<Props>) =>
  [props.style]
    .flat()
    .some(
      (style) => Predicate.hasProperty(style, "flexDirection") && style.flexDirection === "row"
    );

test("the note sits under the Hosts' states, never beside them (ENG-845)", () => {
  const footer = expand(
    createElement(
      StatusFooter,
      { note: NOTE },
      createElement(StatusItem, { color: "amber", label: HOST })
    )
  );

  if (!holdsBoth(footer)) throw new Error("the footer lost the note or the Host");
  expect(isRow(shared(footer))).toBe(false);
});
