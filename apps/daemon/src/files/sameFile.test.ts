import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { read } from "../data/read.ts";
import { readPreviousFile } from "../harness/claude/readPrevious.ts";
import { OUTPUT_LOG, OUTPUT_LOG_PREVIOUS, outputRotation } from "../service/outputLog.ts";
import { readCheckoutFile } from "../traces/instrumentation/read.ts";
import { openUsageDb } from "../usage/db.ts";
import { indexFile } from "../usage/indexer.ts";
import { writerOver } from "../usage/writer.ts";
import { openChecked } from "../vulnerabilities/import/read.ts";
import { openEntry, scanFolder } from "./archive/tree.ts";
import { sameFile } from "./sameFile.ts";

/** Two Windows file ids that are one number once rounded. */
const NAMED = 2n ** 60n + 1n;

const SWAPPED = NAMED + 1n;

let dir = "";

let path = "";

let restore: ReadonlyArray<() => void> = [];

/** What the ids at a path and behind a descriptor are now. */
let ids = { path: NAMED, descriptor: NAMED };

type Stat = fs.Stats | fs.BigIntStats;

const withId = (stat: Stat, id: bigint) =>
  Object.defineProperty(stat, "ino", { value: stat instanceof fs.Stats ? Number(id) : id });

/** `real`, whose stats carry `id`: rounded, as a number is, unless the caller asked for a bigint. */
const carrying = <F extends (...args: never[]) => Stat | Promise<Stat> | undefined>(
  real: F,
  id: () => bigint
): F =>
  new Proxy(real, {
    apply: (target, self, args: never[]) => {
      const stat = target.apply(self, args);

      return stat instanceof Promise
        ? stat.then((found) => withId(found, id()))
        : stat && withId(stat, id());
    },
  });

/** Every stat of the real files, with `ids` as their inodes, as a Windows Host could report them. */
const stubIds = () => {
  const atPath = () => ids.path;
  // Read before the spies take their names.
  const { fstatSync, lstatSync, statSync } = fs;
  const { lstat, open, stat } = fsp;

  const spies = [
    spyOn(fs, "fstatSync").mockImplementation(carrying(fstatSync, () => ids.descriptor)),
    spyOn(fs, "lstatSync").mockImplementation(carrying(lstatSync, atPath)),
    spyOn(fs, "statSync").mockImplementation(carrying(statSync, atPath)),
    spyOn(fsp, "lstat").mockImplementation(carrying(lstat, atPath)),
    spyOn(fsp, "stat").mockImplementation(carrying(stat, atPath)),
    spyOn(fsp, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);

      return Object.defineProperty(handle, "stat", {
        value: carrying(handle.stat.bind(handle), () => ids.descriptor),
      });
    }),
  ];

  restore = spies.map((spy) => () => spy.mockRestore());
};

beforeEach(async () => {
  dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "polaris-ids-")));
  path = join(dir, "a.txt");
  await fsp.writeFile(path, "hello\n");
  ids = { path: NAMED, descriptor: NAMED };
  stubIds();
});

afterEach(async () => {
  for (const undo of restore) undo();
  restore = [];
  await fsp.rm(dir, { recursive: true, force: true });
});

test("ids apart by less than a double can hold are two files", () => {
  expect(Number(NAMED)).toBe(Number(SWAPPED));
  expect(sameFile({ dev: 1n, ino: NAMED }, { dev: 1n, ino: SWAPPED })).toBe(false);
  expect(sameFile({ dev: NAMED, ino: 1n }, { dev: SWAPPED, ino: 1n })).toBe(false);
  expect(sameFile({ dev: 1n, ino: NAMED }, { dev: 1n, ino: NAMED })).toBe(true);
});

const REFUSED = "refused";

/** Each reader that opens a path it has checked: what it reads, or that it refused. */
const readers: ReadonlyArray<[string, () => Promise<string>]> = [
  ["a data source's file", async () => (await read(dir, "a.txt")) || REFUSED],
  ["a traces config file", async () => (await readCheckoutFile(dir, "a.txt")) || REFUSED],
  ["the text before a Write", async () => (await readPreviousFile(dir)(path)) ?? REFUSED],
  [
    "a vulnerability import",
    async () => {
      try {
        const fd = openChecked(path);

        try {
          return fs.readFileSync(fd, "utf8");
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        return REFUSED;
      }
    },
  ],
  [
    "a folder archive's entry",
    async () => {
      const { root, entries } = await scanFolder(dir, new AbortController().signal);

      try {
        const entry = entries[0]!;

        // Windows asks the kernel which file it opened, past the stubbed stats.
        const handle = await openEntry(root, entry, {
          os: process.platform,
          identify: (opened) => ({ path: opened, dev: entry.dev, ino: ids.path }),
        });

        try {
          return await handle.readFile("utf8");
        } finally {
          await handle.close();
        }
      } catch {
        return REFUSED;
      }
    },
  ],
];

test.each(readers)("%s is read, but not once another file took its place", async (_, reads) => {
  expect(await reads()).toBe("hello\n");
  ids.descriptor = SWAPPED;
  expect(await reads()).toBe(REFUSED);
});

test("stdout that is another file than the service log never rolls over", async () => {
  const log = join(dir, OUTPUT_LOG);
  await fsp.writeFile(log, "a long line\n");
  const fd = fs.openSync(log, "a");

  try {
    ids.descriptor = SWAPPED;
    outputRotation({ dir, fd, maxBytes: 1, checkEvery: 1, platform: "linux" }).wrote();
    expect(await fsp.readdir(dir)).not.toContain(OUTPUT_LOG_PREVIOUS);
    ids.descriptor = NAMED;
    outputRotation({ dir, fd, maxBytes: 1, checkEvery: 1, platform: "linux" }).wrote();
    expect(await fsp.readdir(dir)).toContain(OUTPUT_LOG_PREVIOUS);
  } finally {
    fs.closeSync(fd);
  }
});

test("a usage log replaced by another file is read again from its start", async () => {
  using db = openUsageDb(":memory:");
  const writer = writerOver(db);
  const file = { harness: "claude", path, root: dir } as const;
  await fsp.writeFile(path, "{}\n");
  expect(await indexFile(writer, file)).toBe(3);
  await fsp.appendFile(path, "{}\n");
  expect(await indexFile(writer, file)).toBe(3);
  ids.path = SWAPPED;
  await fsp.appendFile(path, "{}\n");
  expect(await indexFile(writer, file)).toBe(9);
});
