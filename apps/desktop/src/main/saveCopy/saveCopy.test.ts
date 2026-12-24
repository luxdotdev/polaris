import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as fsp from "node:fs/promises";
import { dirname, join } from "node:path";
import { BlobId, FileContent, FileError, UserAccessRequired } from "@polaris/protocol";
import { Effect, Stream, SubscriptionRef } from "effect";
import type { HostView } from "../../shared/api.ts";
import { HostDirectory } from "../hosts.ts";
import { saveCopyHandlers } from "../ipc/saveCopy.ts";
import { SaveCopies, defaultName } from "./index.ts";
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
      stat: () => Effect.succeed({ kind: "file", size: bytes.length, modifiedAt: "a" }),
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
        stat: () => Effect.succeed({ kind: "file", size: 2 ** 20 + 1, modifiedAt: "a" }),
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

test("a busy destination refuses another save until the owner settles", async () => {
  const app = await fixture();
  const waiting = Promise.withResolvers<void>();

  const empty = {
    read: () => Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
  };

  try {
    writeFileSync(app.destination, "original");

    const first = await app.start({
      read: () => {
        waiting.resolve();

        return Effect.never;
      },
    });

    await waiting.promise;
    const second = await app.start(empty);
    expect(await app.done).toMatchObject({ id: second, state: "failed", error: "write-failed" });
    expect(readFileSync(app.destination, "utf8")).toBe("original");
    const cancelled = app.nextTerminal();
    await app.cancel(first);
    expect(await cancelled).toMatchObject({ id: first, state: "cancelled" });
    const saved = app.nextTerminal();
    const third = await app.start(empty);
    expect(await saved).toMatchObject({ id: third, state: "saved" });
    expect(readFileSync(app.destination, "utf8")).toBe("");
  } finally {
    await app.close();
  }
});

for (const change of ["modifiedAt", "size"]) {
  test(`changed ${change} after reading prevents a mixed file from replacing the original`, async () => {
    const app = await fixture();

    try {
      writeFileSync(app.destination, "original");
      const size = 2 ** 20 + 1;
      let replaced = false;
      await app.start({
        stat: () =>
          Effect.succeed({
            kind: "file",
            size: replaced && change === "size" ? size + 1 : size,
            modifiedAt: replaced && change === "modifiedAt" ? "b" : "a",
          }),
        read: ({ offset }) => {
          replaced = offset > 0;

          return Effect.succeed({
            size,
            content: replaced ? FileContent.cases.Inline.make({ text: "B" }) : blob,
          });
        },
        take: () => Effect.succeed(Buffer.alloc(2 ** 20, "A")),
      });
      expect(await app.done).toMatchObject({
        state: "failed",
        error: "read-failed",
        bytesDone: size,
      });
      expect(readFileSync(app.destination, "utf8")).toBe("original");
      expect(readdirSync(app.root)).toEqual(["chosen"]);
    } finally {
      await app.close();
    }
  });
}

test("failed partial removal takes precedence over cancellation", async () => {
  const app = await fixture();

  try {
    const waiting = Promise.withResolvers<void>();

    const id = await app.start({
      read: () => {
        waiting.resolve();

        return Effect.never;
      },
    });

    await waiting.promise;
    const [name] = readdirSync(app.root);

    if (!name) throw new Error("missing partial");
    const temp = join(app.root, name);
    renameSync(temp, join(app.root, "moved"));
    mkdirSync(temp);
    await app.cancel(id);
    expect(await app.done).toMatchObject({ id, state: "failed", error: "write-failed" });
  } finally {
    await app.close();
  }
});

for (const kind of ["file", "folder"] as const) {
  test(`denied ${kind} access does not report a disconnected Host`, async () => {
    const app = await fixture();

    try {
      await app.start(
        {
          signal: new AbortController().signal,
          read: () => Effect.fail(new UserAccessRequired({ what: "files.read" })),
          archive: () => Stream.fail(new UserAccessRequired({ what: "files.archive" })),
        },
        kind
      );
      expect(await app.done).toMatchObject({ state: "failed", error: "read-failed" });
    } finally {
      await app.close();
    }
  });
}

test("IPC retains the known Host label while Reconnecting", async () => {
  const app = await fixture();

  try {
    // SAFETY: the save handler only reads the label, Connection State and Host ID from this view.
    const view = {
      label: "Studio",
      status: { state: "reconnecting", host: { hostId: input.hostId } },
    } as HostView;

    const views = await Effect.runPromise(SubscriptionRef.make<ReadonlyArray<HostView>>([view]));

    const handlers = saveCopyHandlers({
      choosePath: async () => app.destination,
      reveal: () => undefined,
    });

    const id = await Effect.runPromise(
      handlers["files.saveCopy"](input).pipe(
        Effect.provideService(SaveCopies, app.copies),
        Effect.provideService(
          HostDirectory,
          HostDirectory.of({
            views,
            entry: () => undefined,
            connection: () => Effect.die("unexpected connection"),
            add: () => Effect.void,
            remove: () => Effect.void,
          })
        )
      )
    );

    expect(await app.done).toMatchObject({
      id,
      hostLabel: "Studio",
      state: "failed",
      error: "host-offline",
    });
  } finally {
    await app.close();
  }
});

for (const [change, remaining] of [
  ["created", ["chosen"]],
  ["replaced", ["chosen", "old"]],
  ["removed", ["old"]],
] as const) {
  test(`commit refuses a destination ${change} during transfer and removes the partial`, async () => {
    const app = await fixture();

    try {
      if (change !== "created") writeFileSync(app.destination, "original");
      await app.start({
        read: () => {
          if (change !== "created") renameSync(app.destination, join(app.root, "old"));

          if (change !== "removed") writeFileSync(app.destination, "other", { flag: "wx" });

          return Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) });
        },
      });
      expect(await app.done).toMatchObject({ state: "failed", error: "write-failed" });

      if (change !== "removed") expect(readFileSync(app.destination, "utf8")).toBe("other");
      expect(readdirSync(app.root).sort()).toEqual([...remaining]);
    } finally {
      await app.close();
    }
  });
}

// "changed!" is as long as "original", so only the modification time tells them apart.
for (const written of ["edited in place", "changed!"]) {
  test(`V-435: commit refuses a confirmed file rewritten in place (${written.length} bytes)`, async () => {
    const app = await fixture();

    try {
      writeFileSync(app.destination, "original");
      // An older file, as one the user picks to replace is: the rewrite moves its time.
      utimesSync(app.destination, 1_000, 1_000);
      const { ino } = statSync(app.destination);
      await app.start({
        read: () => {
          writeFileSync(app.destination, written);

          return Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) });
        },
      });
      expect(await app.done).toMatchObject({ state: "failed", error: "write-failed" });
      expect(readFileSync(app.destination, "utf8")).toBe(written);
      expect(statSync(app.destination).ino).toBe(ino);
      expect(readdirSync(app.root)).toEqual(["chosen"]);
    } finally {
      await app.close();
    }
  });
}

test("V-435: a file only read or re-permissioned during the transfer is still replaced", async () => {
  const app = await fixture();

  try {
    writeFileSync(app.destination, "original");
    await app.start({
      read: () => {
        readFileSync(app.destination);
        chmodSync(app.destination, 0o600);

        return Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) });
      },
    });
    expect(await app.done).toMatchObject({ state: "saved" });
    expect(readFileSync(app.destination, "utf8")).toBe("");
  } finally {
    await app.close();
  }
});

for (const code of ["EPERM", "ENOTSUP", "ENOSYS"]) {
  for (const occupied of [false, true]) {
    test(`link ${code}: ${occupied ? "preserves a later file" : "saves without hard links"}`, async () => {
      const app = await fixture();
      const link = spyOn(fsp, "link").mockRejectedValue(Object.assign(new Error(code), { code }));

      try {
        await app.start({
          stat: () => Effect.succeed({ kind: "file", size: 3, modifiedAt: "a" }),
          read: () => {
            if (occupied) writeFileSync(app.destination, "other", { flag: "wx" });

            return Effect.succeed({
              size: 3,
              content: FileContent.cases.Inline.make({ text: "new" }),
            });
          },
        });
        expect(await app.done).toMatchObject(
          occupied ? { state: "failed", error: "write-failed" } : { state: "saved" }
        );
        expect(readFileSync(app.destination, "utf8")).toBe(occupied ? "other" : "new");
        expect(readdirSync(app.root)).toEqual(["chosen"]);
      } finally {
        link.mockRestore();
        await app.close();
      }
    });
  }
}

test("link EEXIST fails even if the competing file is gone before a retry", async () => {
  const app = await fixture();
  const link = spyOn(fsp, "link").mockRejectedValue(Object.assign(new Error(), { code: "EEXIST" }));

  try {
    await app.start({
      read: () => Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
    });
    expect(await app.done).toMatchObject({ state: "failed", error: "write-failed" });
    expect(readdirSync(app.root)).toEqual([]);
  } finally {
    link.mockRestore();
    await app.close();
  }
});

for (const swapped of [false, true]) {
  test(`failed fallback rename removes only the owned placeholder (swapped: ${swapped})`, async () => {
    const app = await fixture();

    const link = spyOn(fsp, "link").mockRejectedValue(
      Object.assign(new Error(), { code: "EPERM" })
    );

    const rename = spyOn(fsp, "rename").mockImplementation(async () => {
      if (swapped) {
        const other = join(app.root, "other");
        writeFileSync(other, "other");
        renameSync(other, app.destination);
      }

      throw new Error("rename failed");
    });

    try {
      await app.start({
        read: () =>
          Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
      });
      expect(await app.done).toMatchObject({ state: "failed", error: "write-failed" });
      expect(readdirSync(app.root)).toEqual(swapped ? ["chosen"] : []);

      if (swapped) expect(readFileSync(app.destination, "utf8")).toBe("other");
    } finally {
      rename.mockRestore();
      link.mockRestore();
      await app.close();
    }
  });
}

test("V-435: a placeholder another program wrote into is neither replaced nor removed", async () => {
  const app = await fixture();
  const link = spyOn(fsp, "link").mockRejectedValue(Object.assign(new Error(), { code: "EPERM" }));

  const rename = spyOn(fsp, "rename").mockImplementation(async () => {
    writeFileSync(app.destination, "other");
    throw new Error("rename failed");
  });

  try {
    await app.start({
      read: () => Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
    });
    expect(await app.done).toMatchObject({ state: "failed", error: "write-failed" });
    expect(readFileSync(app.destination, "utf8")).toBe("other");
  } finally {
    rename.mockRestore();
    link.mockRestore();
    await app.close();
  }
});

test("IPC reveals only completed destinations from this run", async () => {
  const app = await fixture();
  const revealed: string[] = [];

  const handlers = saveCopyHandlers({
    choosePath: async () => app.destination,
    reveal: (path) => revealed.push(path),
  });

  const reveal = (localPath: string) =>
    Effect.runPromise(
      handlers["files.revealSaved"]({ localPath }).pipe(
        Effect.provideService(SaveCopies, app.copies)
      )
    );

  try {
    await reveal(app.destination);
    await app.start({
      read: () => Effect.succeed({ size: 0, content: FileContent.cases.Inline.make({ text: "" }) }),
    });
    expect(await app.done).toMatchObject({ state: "saved" });
    await reveal(join(app.root, "other"));
    await reveal(app.destination);
    expect(revealed).toEqual([app.destination]);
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
