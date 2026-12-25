import { afterEach, beforeEach, expect, test } from "bun:test";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { readStagedFile, StagedRead, TEXT_HEAD_BYTES } from "./viewing.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => standInBridge(null));

const file = (name: string, mimeType: string) => ({
  hostKey: "mac",
  id: name,
  hostPath: `/staged/${name}`,
  mimeType,
  size: 10,
});

const answer = (mimeType: string, bytes: Uint8Array, size = bytes.length) =>
  fake.answerOk("files.read", { size, mimeType, content: { kind: "bytes", bytes } });

test("the host's type decides, not the one the file was staged with", async () => {
  // Chromium calls a dropped .ts file an MPEG transport stream.
  answer("text/typescript", new TextEncoder().encode("export {};"));
  expect(await readStagedFile(file("a.ts", "video/mp2t"))).toEqual(
    StagedRead.Text({ text: "export {};", cut: false })
  );

  answer("application/pdf", new Uint8Array([37, 80, 68, 70]), 9000);
  expect(await readStagedFile(file("a", ""))).toEqual(
    StagedRead.Streamed({ status: { size: 9000, mimeType: "application/pdf" } })
  );
});

test("a long text is cut at the head read, without half a character at its end", async () => {
  // "é" is two bytes; the read ends after its first.
  const head = new TextEncoder().encode("caf\u00e9").slice(0, 4);

  answer("text/plain", head, TEXT_HEAD_BYTES + 1);
  expect(await readStagedFile(file("a.txt", "text/plain"))).toEqual(
    StagedRead.Text({ text: "caf", cut: true })
  );
});

test("a binary file with a text file's name has no preview", async () => {
  answer("text/markdown", new Uint8Array([1, 0, 2]));
  expect(await readStagedFile(file("a.md", "text/markdown"))).toEqual(StagedRead.NoPreview());
});

test("an SVG shows as an image; one the app won't draw has no preview, a lost host is unreadable", async () => {
  const svg = file("a.svg", "image/svg+xml");

  answer("image/svg+xml", new TextEncoder().encode("<svg/>"));
  fake.answerOk("images.read", {
    bytes: new Uint8Array([60]),
    mimeType: "image/svg+xml",
    width: 1,
    height: 1,
  });
  expect((await readStagedFile(svg))._tag).toBe("Image");

  fake.refuse("images.read", { code: "Unknown", message: "Polaris can't preview this image" });
  expect(await readStagedFile(svg)).toEqual(StagedRead.NoPreview());

  fake.refuse("images.read", { code: "NotConnected", message: "gone" });
  expect(await readStagedFile(svg)).toEqual(StagedRead.Unreadable());
});
