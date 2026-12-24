import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { mount } from "../../hookHarness.testing.ts";
import { expand, mockNative, texts } from "../../settings/telemetry/render.testing.ts";
import type { ReviewFrameProps } from "./Frame.tsx";
import type { AcceptState } from "../model.ts";
import { ReplyView } from "../reply.ts";

mockNative();

const { ReviewFrame } = await import("./Frame.tsx");

const { ActionBar } = await import("../ActionBar.tsx");

interface Host {
  readonly children?: ReactNode;
  readonly onLayout?: (event: {
    readonly nativeEvent: { readonly layout: { readonly height: number } };
  }) => void;
}

const label = (text: string) => createElement("Text", null, text);

const childrenOf = (node: ReactNode): ReadonlyArray<ReactElement<Host>> =>
  // SAFETY: the frame's own views hold only elements, or null for the header.
  [(node as ReactElement<Host>).props.children].flat() as ReadonlyArray<ReactElement<Host>>;

const bar = (reply: ReplyView, accept: AcceptState) => (alone: boolean) =>
  createElement(ActionBar, {
    alone,
    reply,
    accept,
    notice: null,
    turnNumber: 4,
    criticals: 0,
    bottomInset: 20,
    onAccept: () => undefined,
    onReply: () => undefined,
  });

/** The frame with Send back's `reply`, laid out with `room` points over the keyboard. */
const frame = (reply: ReplyView, room: number, accept: AcceptState = { kind: "ready" }) => {
  const props: ReviewFrameProps = {
    style: [],
    windowTop: 64,
    replying: !ReplyView.$is("Closed")(reply),
    header: label("header"),
    body: label("body"),
    bar: bar(reply, accept),
    children: label("file viewer"),
  };

  const pane = mount(() => ReviewFrame(props));

  childrenOf(pane.current())[0]?.props.onLayout?.({ nativeEvent: { layout: { height: room } } });

  return pane.current();
};

const closed = ReplyView.Closed({ canOpen: true });

const typing = ReplyView.Typing({ text: "Read it from the environment", canSend: true });

/** What the frame shows, without the file viewer over it. */
const shown = (tree: ReactNode) => texts(expand(childrenOf(tree)[0]));

const ALL = ["header", "body", "Send back", "Accept turn 4"];

test("the action bar floats in a box the keyboard shrinks, not in the keyboard view itself", () => {
  const tree = frame(typing, 600);
  const [room] = childrenOf(tree);
  const holder = childrenOf(room).at(-1);

  expect(tree).toMatchObject({
    type: "KeyboardAvoidingView",
    props: { behavior: "padding", keyboardVerticalOffset: 64, enabled: true },
  });

  expect(holder).toMatchObject({ type: "View", props: { style: { flex: 1 } } });
  expect(texts(expand(holder))).toEqual(["body", "Cancel", "Send", "Send back", "Accept turn 4"]);
});

describe("in the lower pane of a tall unfolded Duo (ENG-1791)", () => {
  // The simulator's: 600pt down to the keyboard, less the pane's top at 476 and its tabs.
  const LEFT = 60;

  test("the reply stands alone, so the bar never climbs over the thread's composer", () => {
    const paused: AcceptState = { kind: "paused", critical: 1 };

    // Accept's own status goes with it.
    for (const accept of [{ kind: "ready" } as const, paused])
      expect(shown(frame(typing, LEFT, accept))).toEqual(["body", "Cancel", "Send"]);
  });

  test("a send that failed still says why", () => {
    const failed = ReplyView.Failed({ text: "Read it", message: "garden didn’t answer" });

    expect(shown(frame(failed, LEFT))).toContain("garden didn’t answer");
  });

  test("the thread's keyboard moves nothing here: only an open reply makes room for its own", () => {
    const tree = frame(closed, LEFT);

    expect(tree).toMatchObject({ props: { enabled: false } });
    expect(shown(tree)).toEqual(ALL);
  });

  test("with room for all of it, a reply hides nothing", () => {
    expect(shown(frame(typing, 400))).toEqual([
      "header",
      "body",
      "Cancel",
      "Send",
      ...ALL.slice(2),
    ]);
  });
});
