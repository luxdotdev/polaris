import { expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  fstatSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { tempDir, write } from "../../git/testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { handleArchive, handleReadFile } from "../FilesRpcs.ts";
import { sameFile } from "../sameFile.ts";
import { makeFakeBlobChannel } from "../testing.ts";
import { createDirectoryReader } from "./directory.ts";
import { scanFolder } from "./tree.ts";

const collect = (path: string) => Effect.runPromise(Stream.runCollect(handleArchive({ path })));

const failure = (path: string) =>
  Effect.runPromise(Effect.flip(Stream.runDrain(handleArchive({ path }))));

posixTest("system unzip, Unix links and FIFO")(
  "extracts a tree, including empty folders, without copying links or special files",
  async () => {
    const root = tempDir();
    const tree = join(root, "tree");
    const binary = Buffer.alloc(400_000).map((_, i) => i % 251);
    write(tree, "nested/.hidden", "contents\n");
    write(tree, "zero", "");
    mkdirSync(join(tree, "nested/empty"));
    writeFileSync(join(tree, "big"), binary);
    write(root, "outside/secret", "private");
    symlinkSync("../outside", join(tree, "link"));
    symlinkSync("../../outside/secret", join(tree, "nested/file"));
    symlinkSync(".", join(tree, "cycle"));
    expect(Bun.spawnSync(["mkfifo", join(tree, "pipe")]).exitCode).toBe(0);

    const chunks = await collect(tree);
    let offset = 0;
    let done = 0;

    for (const chunk of chunks) {
      expect(chunk.bytes.length).toBeGreaterThan(0);
      expect(chunk.bytes.length).toBeLessThanOrEqual(128 * 1024);
      offset += chunk.bytes.length;
      expect(chunk.bytesDone).toBe(offset);
      expect(chunk.entriesTotal).toBe(5);
      expect(chunk.entriesDone).toBeGreaterThanOrEqual(done);
      done = chunk.entriesDone;
    }

    expect(done).toBe(5);
    const zip = join(root, "archive.zip");
    writeFileSync(zip, Buffer.concat(chunks.map((c) => c.bytes)));
    const output = join(root, "out");
    const unzip = Bun.spawnSync(["unzip", "-q", zip, "-d", output]);
    expect(unzip.exitCode, unzip.stderr.toString()).toBe(0);
    expect(
      readdirSync(output, { recursive: true, encoding: "utf8" }).sort((a, b) => a.localeCompare(b))
    ).toEqual(["big", "nested", "nested/.hidden", "nested/empty", "zero"]);
    expect(readFileSync(join(output, "big")).equals(binary)).toBe(true);
    expect(readFileSync(join(output, "nested/.hidden"), "utf8")).toBe("contents\n");
    expect(statSync(join(output, "zero")).size).toBe(0);
    expect(statSync(join(output, "nested/empty")).isDirectory()).toBe(true);

    if (process.platform === "darwin") {
      const destination = join(root, "ditto");
      const ditto = Bun.spawnSync(["ditto", "-x", "-k", zip, destination]);
      expect(ditto.exitCode, ditto.stderr.toString()).toBe(0);
      expect(readFileSync(join(destination, "big")).equals(binary)).toBe(true);
      expect(readFileSync(join(destination, "nested/.hidden"), "utf8")).toBe("contents\n");
    }
  }
);

posixTest("Unix hard links and unzip")("hard links extract as independent files", async () => {
  const root = tempDir();
  const tree = join(root, "tree");
  mkdirSync(join(tree, "sub"), { recursive: true });
  write(tree, "one", "same bytes");
  linkSync(join(tree, "one"), join(tree, "two"));
  const chunks = await collect(tree);
  const zip = join(root, "archive.zip");
  writeFileSync(zip, Buffer.concat(chunks.map((c) => c.bytes)));
  const out = join(root, "out");
  const unzip = Bun.spawnSync(["unzip", "-q", zip, "-d", out]);
  expect(unzip.exitCode, unzip.stderr.toString()).toBe(0);

  for (const name of ["one", "two"]) {
    expect(readFileSync(join(out, name), "utf8")).toBe("same bytes");
    expect(statSync(join(out, name)).nlink).toBe(1);
  }
});

posixTest("POSIX names")(
  "omits unsafe components and their subtrees from ZIP progress and data",
  async () => {
    const root = tempDir();
    write(root, "ok", "keep");

    for (const name of [
      "line\nbreak",
      "esc\x1b",
      "next\u0085",
      "invoice\u202egpj.exe",
      "\u2066dir/file",
      "CON",
      "lpt9.txt",
      "Com¹.dat",
      "nul .txt",
      "aux",
      "trail.",
      "trail ",
      "bad?",
    ]) {
      write(root, name, "omit");
    }

    const chunks = await collect(root);
    expect(chunks.at(-1)?.entriesTotal).toBe(1);
    expect(chunks.at(-1)?.entriesDone).toBe(1);
    const bytes = Buffer.concat(chunks.map((c) => c.bytes));
    expect(bytes.includes("keep")).toBe(true);
    expect(bytes.includes("omit")).toBe(false);
  }
);

test("case and Unicode collisions keep the same spelling regardless of directory order", async () => {
  const root = tempDir();
  const names = ["makefile", "Makefile", "e\u0301", "é", "straße", "STRASSE"];

  for (const name of names) write(root, name, "contents");

  for (const order of [names, names.toReversed()]) {
    const { entries } = await scanFolder(root, new AbortController().signal, () =>
      order.map((name) => ({ name, link: false }))
    );

    expect(entries.map((entry) => entry.name).sort()).toEqual(["Makefile", "STRASSE", "e\u0301"]);
  }
});

posixTest("Unix sockets")("a skipped socket need not have a valid ZIP name", async () => {
  const path = tempDir("zip-", { short: true });
  write(path, "keep", "contents");
  const socket = Bun.listen({ unix: join(path, "service:123"), socket: { data() {} } });

  try {
    const chunks = await collect(path);
    expect(chunks.at(-1)).toMatchObject({ entriesDone: 1, entriesTotal: 1 });
    expect(Buffer.from(chunks[0]!.bytes).includes("contents")).toBe(true);
  } finally {
    socket.stop();
  }
});

test("an empty folder has a complete, empty ZIP directory", async () => {
  const chunks = await collect(tempDir());
  expect(chunks).toHaveLength(1);
  expect(chunks[0]).toMatchObject({ entriesDone: 0, entriesTotal: 0, bytesDone: 22 });
  expect(Buffer.from(chunks[0]!.bytes).toString("hex")).toBe("504b0506" + "00".repeat(18));
});

posixTest("backslash is a separator on Windows")(
  "rejects a name that could extract outside the destination",
  async () => {
    const root = tempDir();
    write(root, "..\\outside", "not a path");
    expect(await failure(root)).toMatchObject({ code: "EINVAL" });
  }
);

const readFailure = (path: string) =>
  Effect.runPromise(
    Effect.flip(handleReadFile({ path, offset: null, length: null })).pipe(
      Effect.provide(makeFakeBlobChannel().layer)
    )
  );

test("a missing path has the same FileError code and path as files.read", async () => {
  const path = join(tempDir(), "missing");
  const read = await readFailure(path);
  expect(read.code).toBe("ENOENT");
  expect(await failure(path)).toMatchObject({ code: read.code, path: read.path });
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "the Host user's access boundary matches files.read",
  async () => {
    const root = tempDir();
    const path = join(root, "private");
    mkdirSync(path);
    chmodSync(root, 0);

    try {
      const read = await readFailure(path);
      expect(read.code).toBe("EACCES");
      expect(await failure(path)).toMatchObject({ code: read.code, path: read.path });
    } finally {
      chmodSync(root, 0o700);
    }
  }
);

const openDescriptors = (path: string) => {
  const file = statSync(path, { bigint: true });

  return readdirSync("/dev/fd")
    .map(Number)
    .filter((fd) => {
      try {
        return sameFile(fstatSync(fd, { bigint: true }), file);
      } catch {
        return false;
      }
    });
};

for (const mode of ["native", "failed native load"]) {
  test(`the scan preserves non-ASCII names and exact file sizes (${mode})`, async () => {
    const path = tempDir();
    write(path, "世界/λ", "hello");

    const read =
      mode === "native"
        ? undefined
        : createDirectoryReader(() => {
            throw new Error("dlopen failed");
          });

    const { entries } = await scanFolder(path, new AbortController().signal, read);
    expect(entries.map(({ name, size }) => [name, size])).toEqual([
      ["世界/", 0],
      ["世界/λ", 5],
    ]);
  });
}

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a directory that can be opened for search but not listed reports EACCES",
  async () => {
    const path = tempDir();
    chmodSync(path, 0o100);

    try {
      expect(await failure(path)).toMatchObject({ code: "EACCES", path });
    } finally {
      chmodSync(path, 0o700);
    }
  }
);

posixTest("/dev/fd and Unix symlinks")(
  "cancellation during a skipped-only scan interrupts enumeration and closes its directory",
  async () => {
    const path = tempDir();

    for (let i = 0; i < 1024; i++) symlinkSync("missing", join(path, String(i)));
    const stop = new AbortController();
    let finished = false;
    const checks = spyOn(stop.signal, "throwIfAborted");

    const walk = scanFolder(path, stop.signal).finally(() => {
      finished = true;
    });

    // Wait for the scanner to consume entries, not just for an in-flight open or read.
    while (!finished && checks.mock.calls.length < 32) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    expect(openDescriptors(path)).toHaveLength(1);
    stop.abort();
    expect(await walk.catch((cause: unknown) => cause)).toBe(stop.signal.reason);
    expect(openDescriptors(path)).toEqual([]);
  }
);

posixTest("/dev/fd")(
  "downstream cancellation after one pull closes the file without reading ahead",
  async () => {
    const root = tempDir();
    const path = join(root, "large");
    const content = Buffer.alloc(2 * 1024 * 1024).map((_, i) => i % 251);
    writeFileSync(path, content);

    const chunks = await Effect.runPromise(
      handleArchive({ path: root }).pipe(
        Stream.tap((chunk) =>
          Effect.sync(() => {
            const descriptors = openDescriptors(path);
            expect(descriptors).toHaveLength(1);
            const next = Buffer.alloc(32);
            expect(readSync(descriptors[0]!, next, 0, next.length, null)).toBe(next.length);
            const payload = chunk.bytes.length - 30 - "large".length;
            expect(next.equals(content.subarray(payload, payload + next.length))).toBe(true);
          })
        ),
        Stream.take(1),
        Stream.runCollect
      )
    );

    expect(chunks[0]?.entriesDone).toBe(0);
    expect(openDescriptors(path)).toEqual([]);
  }
);

const changeAfterFirstPull = async (path: string, change: () => void) => {
  const emitted: Uint8Array[] = [];
  let done = 0;

  const code = await Effect.runPromise(
    handleArchive({ path }).pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          emitted.push(chunk.bytes);
          done = chunk.entriesDone;

          if (emitted.length === 1) change();
        })
      ),
      Effect.match({ onFailure: (error) => error.code, onSuccess: () => "complete" })
    )
  );

  expect(emitted.length).toBeGreaterThan(0);

  return { bytes: Buffer.concat(emitted), done, code };
};

for (const { when, size, name } of [
  { when: "before another full fragment", size: 400_000, name: "target" },
  { when: "before the final partial fragment", size: 150_000, name: "target" },
  { when: "before opening the file", size: 400_000, name: "nested/target" },
]) {
  test(`an equal-size rewrite ${when} emits no replacement data or completed entry`, async () => {
    const path = tempDir();
    // The scan visits root files before nested files regardless of directory order.
    const nested = name.includes("/");

    if (nested) write(path, "first", "x".repeat(300_000));
    const target = join(path, name);
    write(path, name, "a".repeat(size));
    utimesSync(target, 1_000_000_000, 1_000_000_000);

    const { bytes, done, code } = await changeAfterFirstPull(path, () => {
      writeFileSync(target, "b".repeat(size), { flag: "r+" });
    });

    expect(bytes.includes("b".repeat(32))).toBe(false);
    expect(done).toBeLessThan(nested ? 3 : 1);
    expect(code).toBe("ESTALE");
  });
}

for (const links of [1, 2]) {
  posixTest("Unix symlinks")(
    `a folder replaced by a symlink after the scan cannot supply bytes (nlink=${links})`,
    async () => {
      const root = tempDir();
      const path = join(root, "tree");
      write(path, "first", "x".repeat(300_000));
      write(path, "nested/file", "original");

      if (links > 1) linkSync(join(path, "nested/file"), join(root, "sibling"));
      const nested = join(path, "nested");
      const moved = join(root, "elsewhere");

      const result = await changeAfterFirstPull(path, () => {
        renameSync(nested, moved);
        symlinkSync(moved, nested);
      });

      expect(result.bytes.includes("original")).toBe(false);
      expect(result.code).toBe("ESTALE");
    }
  );
}
