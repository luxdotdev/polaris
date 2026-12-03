import { expect, test } from "bun:test";
import type { BinaryFile } from "../index.ts";
import { selectionText } from "./copy.ts";

function file(bytes: Uint8Array): BinaryFile {
  return {
    hostKey: "fixture",
    path: "/sample.bin",
    size: bytes.length,
    mimeType: "application/octet-stream",
    read: async (offset, length) => bytes.slice(offset, offset + length),
    blob: async () => {
      throw new Error("Whole-file read forbidden");
    },
  };
}

test("copies the selected bytes in hex and decodes UTF-8 across read boundaries", async () => {
  const bytes = new Uint8Array(65_538).fill(65);
  bytes.set([0xe2, 0x82, 0xac], 65_535);
  const source = file(bytes);
  expect(await selectionText(source, 65_535, 65_538, false, new AbortController().signal)).toBe(
    "e2 82 ac"
  );
  const text = await selectionText(source, 0, bytes.length, true, new AbortController().signal);
  expect(text.slice(-2)).toBe("A€");
  expect(text.length).toBe(65_536);
});

test("rejects oversized selection before reading and stops copying after cancellation", async () => {
  const source = file(new Uint8Array(1));

  const oversized = await selectionText(
    source,
    0,
    1_048_577,
    false,
    new AbortController().signal
  ).catch(String);

  expect(oversized).toContain("Copy up to 1 MiB");
  const controller = new AbortController();
  controller.abort();
  const cancelled = await selectionText(source, 0, 1, true, controller.signal).catch(String);

  expect(cancelled).toContain("AbortError");
});
