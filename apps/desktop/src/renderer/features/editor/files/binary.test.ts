import { afterEach, expect, test } from "bun:test";
import { standInBridge } from "../../bridge.ts";
import { binaryFile } from "./binary.ts";

afterEach(() => standInBridge(null));

const source = (bytes: Uint8Array) => {
  const ranges: Array<{ offset: number; length: number }> = [];
  standInBridge({
    request: (_method, input) => {
      // SAFETY: BinaryFile only calls files.read with a concrete range.
      const range = input as { offset: number; length: number };
      ranges.push(range);

      // SAFETY: this boundary fake returns the files.read response consumed by BinaryFile.
      return Promise.resolve({
        ok: true,
        value: {
          size: bytes.length,
          mimeType: "application/octet-stream",
          content: { kind: "bytes", bytes: bytes.slice(range.offset, range.offset + range.length) },
        },
      }) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  });

  return ranges;
};

const file = (size: number) =>
  binaryFile({ hostKey: "host", path: "/file", size, mimeType: "application/octet-stream" });

test("range reads return exact bytes and clamp at EOF", async () => {
  const ranges = source(Uint8Array.of(0, 255, 2, 3));
  expect(await file(4).read(1, 2)).toEqual(Uint8Array.of(255, 2));
  expect(await file(4).read(3, 99)).toEqual(Uint8Array.of(3));
  expect(await file(4).read(4, 99)).toEqual(new Uint8Array());
  expect(ranges.map(({ offset, length }) => [offset, length])).toEqual([
    [1, 2],
    [3, 1],
  ]);
});

test("blob reads in bounded sequential chunks and preserves bytes and MIME", async () => {
  const bytes = new Uint8Array(2 * 1024 * 1024 + 7).fill(255);
  bytes[1024 * 1024] = 42;
  const ranges = source(bytes);
  const blob = await file(bytes.length).blob();
  expect(blob.type).toBe("application/octet-stream");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  expect(ranges.map(({ offset, length }) => [offset, length])).toEqual([
    [0, 1048576],
    [1048576, 1048576],
    [2097152, 7],
  ]);
});

test("an aborted blob starts no reads", async () => {
  const ranges = source(Uint8Array.of(1));
  const controller = new AbortController();
  controller.abort();
  await Promise.resolve(expect(file(1).blob(controller.signal)).rejects.toThrow());
  expect(ranges).toHaveLength(0);
});
