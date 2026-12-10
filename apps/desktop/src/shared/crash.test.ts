import { expect, test } from "bun:test";
import { Schema } from "effect";
import { RendererCrash } from "./crash.ts";

test("renderer crash IPC strips every caller-supplied text field", () => {
  const decode = Schema.decodeUnknownSync(RendererCrash);

  expect(
    decode({
      kind: "boundary",
      externalFrames: 2,
      pane: "private pane",
      message: "private message",
      stack: "private stack",
      componentStack: "private component stack",
    })
  ).toEqual({ kind: "boundary", externalFrames: 2 });
});
