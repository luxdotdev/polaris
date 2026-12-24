import { expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { createElement } from "react";
import { expand, mockNative, texts } from "../settings/telemetry/render.testing.ts";

mockNative();

const { ContextGate } = await import("./ContextGate.tsx");

/** The Changes tab with nothing focused, as rendered. */
const words = (connection: ConnectionState, folded: boolean) =>
  texts(
    expand(
      createElement(ContextGate, {
        folded,
        connection,
        hostName: "vega-studio",
        context: null,
        pane: () => null,
      })
    )
  );

test("the Changes tab names an away Host before its thread arrives, not Connecting… (ENG-1677)", () => {
  expect(words("offline", false)).toEqual(["vega-studio offline"]);
  expect(words("connected", false)).toEqual(["Connecting…"]);
  expect(words("offline", true)).toEqual(["Tap a tool call, file or finding to inspect it."]);
});
