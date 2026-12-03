import { expect, test } from "bun:test";
import type { BinaryFile } from "../index.ts";
import { CHUNK_BYTES } from "./model.ts";
import { ChunkReader } from "./reader.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const source = (read: BinaryFile["read"]): BinaryFile => ({
  hostKey: "test",
  path: "/large.bin",
  size: 8 * 1024 ** 3,
  mimeType: "application/octet-stream",
  read,
  blob: () => Promise.reject(new Error("Whole-file read forbidden")),
});

test("cancels stale reads, bounds concurrency even when abort is ignored, and discards late data", async () => {
  const pending: Array<{
    offset: number;
    signal: AbortSignal | undefined;
    resolve: (bytes: Uint8Array) => void;
  }> = [];

  const reader = new ChunkReader(
    source(
      (offset, _length, signal) =>
        new Promise((resolve) => pending.push({ offset, signal, resolve }))
    ),
    () => {}
  );

  reader.window([0, CHUNK_BYTES]);
  reader.window([CHUNK_BYTES * 20]);
  expect(pending).toHaveLength(2);
  expect(pending.every((item) => item.signal?.aborted)).toBe(true);
  pending[0]?.resolve(new Uint8Array(CHUNK_BYTES));
  await tick();
  expect(reader.cache.get(0)).toBeUndefined();
  expect(pending[2]?.offset).toBe(CHUNK_BYTES * 20);
  pending[2]?.resolve(new Uint8Array(CHUNK_BYTES).fill(42));
  await tick();
  expect(reader.cache.get(CHUNK_BYTES * 20)?.[0]).toBe(42);
  reader.dispose();
  pending[1]?.resolve(new Uint8Array(CHUNK_BYTES));
});

test("surfaces short reads and retries instead of showing missing bytes as zero", async () => {
  let short = true;

  const reader = new ChunkReader(
    source(async (_offset, length) => new Uint8Array(short ? 1 : length).fill(7)),
    () => {}
  );

  reader.window([0]);
  await tick();
  expect(reader.error).toBe(true);
  expect(reader.cache.get(0)).toBeUndefined();
  short = false;
  reader.retry();
  await tick();
  expect(reader.error).toBe(false);
  expect(reader.cache.get(0)?.[16]).toBe(7);
  reader.dispose();
});

test("clamps the final read and never publishes disposed results", async () => {
  const file = source(async (_offset, length) => new Uint8Array(length).fill(19));
  const reader = new ChunkReader({ ...file, size: 65_539 }, () => {});
  reader.window([65_536]);
  await tick();
  expect(reader.cache.get(65_536)).toEqual(new Uint8Array([19, 19, 19]));
  reader.window([0]);
  reader.dispose();
  await tick();
  expect(reader.cache.get(0)).toBeUndefined();
});

test("scrolling through distant chunks keeps the reader cache at 512 KiB", async () => {
  const reader = new ChunkReader(
    source(async (offset, length) => new Uint8Array(length).fill(offset / CHUNK_BYTES)),
    () => {}
  );

  for (let index = 0; index < 20; index++) {
    reader.window([index * CHUNK_BYTES]);
    await tick();
  }

  expect(reader.cache.byteLength).toBe(524_288);
  expect(reader.cache.get(0)).toBeUndefined();
  expect(reader.cache.get(19 * CHUNK_BYTES)?.[0]).toBe(19);
  reader.dispose();
});
