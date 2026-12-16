import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BlobId, FileContent, FileError } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { defaultName } from "./index.ts";
import { fixture, input } from "./saveCopy.testing.ts";

const blob = FileContent.cases.Blob.make({ blobId: BlobId.make("blob") });

test("only a safe leaf reaches the native Downloads panel", () => {
  for (const suggestedName of ["../../.ssh/authorized_keys", "C:\\evil\\authorized_keys\u0000"]) {
    const name = defaultName({ ...input, suggestedName });
    expect(name).toBe("authorized_keys");
    expect(dirname(join("Downloads", name))).toBe("Downloads");
  }

  expect(defaultName({ ...input, suggestedName: "..", kind: "folder" })).toBe("download.zip");
  expect(defaultName({ ...input, suggestedName: "work.zip", kind: "folder" })).toBe("work.zip");
});

test("bounded blob windows and an inline UTF-8 tail replace only the chosen file byte for byte", async () => {
  const app = await fixture();

  try {
    const bytes = Buffer.concat([
      Buffer.alloc(2 ** 20, 255),
      Buffer.alloc(2 ** 20, 42),
      Buffer.from("\ufeffé"),
    ]);

    let chunk: Uint8Array = new Uint8Array();
    let windows = 0;

    const id = await app.start({
      read: ({ offset, length }) => {
        windows++;
        chunk = bytes.subarray(offset, offset + length);

        const content =
          chunk.length === 5 ? FileContent.cases.Inline.make({ text: "\ufeffé" }) : blob;

        return Effect.succeed({ size: bytes.length, content });
      },
      take: () => Effect.succeed(chunk),
    });

    expect(await app.done).toMatchObject({
      id,
      hostLabel: "Studio",
      state: "saved",
      localPath: app.destination,
      bytesDone: bytes.length,
      bytesTotal: bytes.length,
    });
    expect(windows).toBeGreaterThan(1);
    expect(readFileSync(app.destination).equals(bytes)).toBe(true);
    expect(readdirSync(app.root)).toEqual(["chosen"]);
  } finally {
    await app.close();
  }
});

for (const stop of ["cancel", "disconnect", "read error"]) {
  test(`${stop} after one window removes the partial and preserves the destination`, async () => {
    const app = await fixture();

    try {
      writeFileSync(app.destination, "original");
      const lost = new AbortController();
      const waiting = Promise.withResolvers<void>();

      const id = await app.start({
        signal: lost.signal,
        read: ({ offset, length }) => {
          if (!offset) return Effect.succeed({ size: length + 1, content: blob });
          waiting.resolve();

          return stop === "read error"
            ? Effect.fail(new FileError({ code: "EIO", path: input.path, message: "private" }))
            : Effect.never;
        },
        take: () => Effect.succeed(new Uint8Array(2 ** 20)),
      });

      await waiting.promise;

      if (stop === "cancel") await app.cancel(id);

      if (stop === "disconnect") lost.abort();
      const result = await app.done;
      expect(result.bytesDone).toBeGreaterThan(0);

      if (stop === "cancel") expect(result.state).toBe("cancelled");
      else
        expect(result).toMatchObject({
          state: "failed",
          error: stop === "disconnect" ? "host-offline" : "read-failed",
        });
      expect(readdirSync(app.root)).toEqual(["chosen"]);
      expect(readFileSync(app.destination, "utf8")).toBe("original");
    } finally {
      await app.close();
    }
  });
}

test("archive fragments are appended in order without a known total", async () => {
  const app = await fixture();

  try {
    await app.start(
      {
        archive: () =>
          Stream.fromIterable(
            [1, 2, 3].map((n) => ({
              bytes: Uint8Array.of(n),
              bytesDone: n,
              entriesDone: n,
              entriesTotal: 3,
            }))
          ),
      },
      "folder"
    );
    expect(await app.done).toMatchObject({ state: "saved", bytesDone: 3, bytesTotal: null });
    expect([...readFileSync(app.destination)]).toEqual([1, 2, 3]);
  } finally {
    await app.close();
  }
});

test("failed rename removes the temp file", async () => {
  const app = await fixture();

  try {
    mkdirSync(app.destination);
    await app.start({
      read: () => Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
    });
    expect(await app.done).toMatchObject({ state: "failed", error: "write-failed" });
    expect(readdirSync(app.root)).toEqual(["chosen"]);
  } finally {
    await app.close();
  }
});
