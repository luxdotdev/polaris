import { expect, test } from "bun:test";
import { MediaTokens } from "./media.ts";

test("streams exact slices and EOF without whole-file reads; HEAD does not read", async () => {
  const tokens = new MediaTokens();
  const offsets: Array<[number, number]> = [];

  const url = tokens.open(1, {
    size: 10,
    mimeType: "audio/wav",
    read: async (offset, length) => {
      offsets.push([offset, length]);

      return Uint8Array.from({ length }, (_, i) => offset + i);
    },
  });

  expect(tokens.respond(new Request(url, { method: "HEAD" })).headers.get("Content-Length")).toBe(
    "10"
  );
  expect(offsets).toEqual([]);
  const response = tokens.respond(new Request(url, { headers: { Range: "bytes=2-5" } }));
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe("bytes 2-5/10");
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([2, 3, 4, 5]);
  expect(offsets).toEqual([[2, 4]]);
  const invalid = tokens.respond(new Request(url, { headers: { Range: "bytes=20-" } }));
  expect(invalid.status).toBe(416);
  expect(invalid.headers.get("Content-Range")).toBe("bytes */10");
});

test("large un-ranged responses pull bounded chunks and stop on cancellation", async () => {
  const tokens = new MediaTokens();
  const lengths: number[] = [];

  const url = tokens.open(1, {
    size: 2 ** 32,
    mimeType: "video/mp4",
    read: async (_, length) => {
      lengths.push(length);

      return new Uint8Array(length);
    },
  });

  const reader = tokens.respond(new Request(url)).body!.getReader();
  await reader.read();
  await reader.cancel();
  expect(lengths).toEqual([1024 * 1024]);
});

test("revocation is owner scoped, blocks new requests and aborts a held read", async () => {
  const tokens = new MediaTokens();
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();

  let signal: AbortSignal | undefined;

  const url = tokens.open(1, {
    size: 100,
    mimeType: "audio/wav",
    read: async (_, length, current) => {
      signal = current;
      started.resolve();
      await held.promise;

      return new Uint8Array(length);
    },
  });

  tokens.revoke(2, url);
  expect(tokens.respond(new Request(url, { method: "HEAD" })).status).toBe(200);
  const pending = tokens.respond(new Request(url)).arrayBuffer();
  await started.promise;
  tokens.revoke(1, url);
  expect(signal?.aborted).toBe(true);
  held.resolve();
  await Promise.resolve(expect(pending).rejects.toThrow());
  expect(tokens.respond(new Request(url)).status).toBe(404);
  expect(tokens.respond(new Request("polaris-media://file/not-a-token")).status).toBe(404);
});

test("renderer retirement revokes its tokens only; dispose revokes the rest", () => {
  const tokens = new MediaTokens();
  const file = { size: 0, mimeType: "audio/wav", read: async () => new Uint8Array() };

  const a = tokens.open(1, file),
    b = tokens.open(2, file);

  tokens.retire(1);
  expect(tokens.respond(new Request(a)).status).toBe(404);
  expect(tokens.respond(new Request(b)).headers.get("Content-Length")).toBe("0");
  expect(tokens.respond(new Request(b, { headers: { Range: "bytes=0-" } })).status).toBe(416);
  tokens.dispose();
  expect(tokens.respond(new Request(b)).status).toBe(404);
});
