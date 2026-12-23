/** What the Update's unpacker writes, for honest zips and for damaged ones. */
import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { unzip } from "./unzip.ts";
import { FOLDER, LINK, zipOf, type ZipEntry } from "./zip.testing.ts";

const home = mkdtempSync(join(tmpdir(), "polaris-unzip-"));

/** The only folder an unpacking may write to; everything beside it must stay as it was. */
const into = join(home, "nest/into");

const LIMIT = 1024 ** 2;

const reset = () => {
  rmSync(join(home, "nest"), { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
};

beforeEach(reset);

afterAll(() => rmSync(home, { recursive: true, force: true }));

/** Null when it unpacked, else why it was refused. */
const unpacked = async (zip: Uint8Array, limit = LIMIT, signal = new AbortController().signal) => {
  writeFileSync(join(home, "update.zip"), zip);
  const file = await open(join(home, "update.zip"), "r");

  try {
    await unzip({ file, into, limit, signal });

    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "not an Error";
  } finally {
    await file.close();
  }
};

const written = () =>
  readdirSync(into, { recursive: true, encoding: "utf8" }).filter((path) =>
    lstatSync(join(into, path)).isFile()
  );

const nothingEscaped = () => {
  expect(readdirSync(home).toSorted()).toEqual(["nest", "update.zip"]);
  expect(readdirSync(join(home, "nest"))).toEqual(["into"]);
};

const entryGen = gen
  .tuple(
    gen.array(gen.constantFrom("a", "b", "c.asar", "é"), { minLength: 0, maxLength: 3 }),
    gen.array(gen.int({ min: 0, max: 255 }), { minLength: 0, maxLength: 40 }),
    gen.constantFrom(1, 700),
    gen.constantFrom("stored", "deflated", "described")
  )
  .map(([folders, bytes, times, form]) => ({
    folders,
    data: new Uint8Array(Array.from({ length: times }, () => bytes).flat()),
    deflate: form !== "stored",
    described: form === "described",
  }));

const zipGen = gen.array(entryGen, { minLength: 1, maxLength: 6 }).map((entries) =>
  entries.map(({ folders, ...entry }, i): ZipEntry => ({
    name: [...folders.map((folder) => `${folder}.d`), `file-${i}`].join("/"),
    ...entry,
  }))
);

propTest(
  "an honest zip unpacks to exactly the files it holds",
  property(zipGen, async (entries) => {
    reset();
    expect(await unpacked(zipOf(entries))).toBeNull();
    expect(written().toSorted()).toEqual(
      entries.map((entry) => join(...entry.name.split("/"))).toSorted()
    );

    for (const entry of entries)
      expect(new Uint8Array(readFileSync(join(into, entry.name)))).toEqual(
        new Uint8Array(Buffer.from(entry.data))
      );
  })
);

propTest(
  "a zip with any byte changed writes nothing outside its folder and never passes the limit",
  property(
    zipGen,
    gen.int({ min: 0, max: 1_000_000 }),
    gen.int({ min: 1, max: 255 }),
    async (entries, place, flip) => {
      reset();
      const zip = zipOf(entries);

      // Mostly the listing and end record, where the names, sizes and offsets are.
      const from = place % 4 === 0 ? 0 : Math.max(0, zip.length - 60 * entries.length - 22);
      const at = from + (place % (zip.length - from));

      zip[at] = (zip[at] ?? 0) ^ flip;
      await unpacked(zip, 256 * 1024);
      nothingEscaped();
      expect(
        written().reduce((sum, path) => sum + statSync(join(into, path)).size, 0)
      ).toBeLessThanOrEqual(256 * 1024);
    }
  )
);

test.skipIf(process.platform === "win32")(
  "modes, folders and links come out as listed",
  async () => {
    const zip = zipOf([
      { name: "App.app/", data: "", mode: FOLDER },
      { name: "App.app/empty/", data: "", mode: FOLDER },
      { name: "App.app/current", data: "bin/tool", mode: LINK },
      { name: "App.app/bin/tool", data: "run", mode: 0o104755 },
      { name: "App.app/app.asar", data: "archive", deflate: true },
    ]);

    expect(await unpacked(zip)).toBeNull();
    expect(readdirSync(join(into, "App.app/empty"))).toEqual([]);
    expect(readlinkSync(join(into, "App.app/current"))).toBe("bin/tool");
    expect(readFileSync(join(into, "App.app/current"), "utf8")).toBe("run");
    // Executable, without the setuid bit the zip asked for.
    expect(statSync(join(into, "App.app/bin/tool")).mode & 0o7700).toBe(0o700);
    expect(statSync(join(into, "App.app/app.asar")).mode & 0o111).toBe(0);
  }
);

/** Outside the folder as a zip names it: from the root with "/", on Windows too. */
const absolute = join(home, "out.txt")
  .replace(/^[A-Za-z]:/, "")
  .replaceAll("\\", "/");

test.each([
  ["climbs", [{ name: "../out.txt", data: "x" }], "outside its folder"],
  ["climbs from within", [{ name: "a/../../out.txt", data: "x" }], "outside its folder"],
  ["is absolute", [{ name: absolute, data: "x" }], "outside its folder"],
  ["is a device", [{ name: "null", data: "", mode: 0o020666 }], "not a file"],
  [
    "is listed twice",
    [
      { name: "a", data: "x" },
      { name: "a", data: "y" },
    ],
    "EEXIST",
  ],
] satisfies ReadonlyArray<[string, ReadonlyArray<ZipEntry>, string]>)(
  "an entry that %s is refused",
  async (_, entries, reason) => {
    expect(await unpacked(zipOf(entries))).toContain(reason);
    nothingEscaped();
  }
);

const listed: ZipEntry = { name: "a", data: "x" };

const bomb: ZipEntry = { name: "bomb", data: new Uint8Array(2 * LIMIT), deflate: true };

const DIFFERS = "differs from its listing";

const UNLISTED = "bytes it does not list";

// Each of these passed the limit while ditto, which reads the entries' own headers, wrote more.
test.each([
  ["an entry it doesn't list, first", zipOf([{ ...bomb, unlisted: true }, listed]), UNLISTED],
  ["an entry it doesn't list, last", zipOf([listed, { ...bomb, unlisted: true }]), UNLISTED],
  ["an entry past the stated count", zipOf([listed, bomb], 1), UNLISTED],
  [
    "an entry inside another's packed bytes",
    zipOf([{ ...listed, deflate: true, trailing: zipOf([bomb]) }]),
    UNLISTED,
  ],
  ["another name", zipOf([{ ...listed, local: { name: "b" } }]), DIFFERS],
  ["another method", zipOf([{ ...listed, local: { method: 8 } }]), DIFFERS],
  ["another size", zipOf([{ ...listed, local: { size: 9 } }]), DIFFERS],
  ["stored data with its size only after it", zipOf([{ ...listed, described: true }]), DIFFERS],
] satisfies ReadonlyArray<[string, Uint8Array, string]>)(
  "a zip that holds %s is refused",
  async (_, zip, reason) => {
    expect(await unpacked(zip)).toContain(reason);
  }
);

test("sizes written after an entry's data must repeat the listed ones", async () => {
  const zip = Buffer.from(zipOf([{ ...listed, deflate: true, described: true }]));
  const size = zip.indexOf(Uint8Array.from([0x50, 0x4b, 7, 8])) + 12;

  expect(await unpacked(zip)).toBeNull();
  reset();
  zip[size] = 9;
  expect(await unpacked(zip)).toContain(DIFFERS);
});

test("a folder that holds data past its listed size is refused", async () => {
  const folder: ZipEntry = { ...bomb, name: "a/", mode: FOLDER, states: 0 };

  expect(await unpacked(zipOf([folder]))).toContain("more than it lists");
});

test("extended attributes ditto packed beside a file are left out; other dot files stay", async () => {
  const zip = zipOf([
    { name: "App.app/notes.txt", data: "x" },
    { name: "App.app/._notes.txt", data: "attributes" },
    { name: "App.app/._alone", data: "planted" },
  ]);

  expect(await unpacked(zip)).toBeNull();
  expect(readdirSync(join(into, "App.app")).toSorted()).toEqual(["._alone", "notes.txt"]);
});

test("extended attributes left out still count, by their listing and by what they hold", async () => {
  const beside = (attributes: Partial<ZipEntry>) =>
    zipOf([
      { name: "notes.txt", data: "x" },
      { name: "._notes.txt", data: new Uint8Array(2 * LIMIT), deflate: true, ...attributes },
    ]);

  expect(await unpacked(beside({}))).toContain("more than the limit");
  expect(await unpacked(beside({ states: 10 }))).toContain("more than it lists");
});

test("a file is never written through a link the zip holds", async () => {
  const outside = join(home, "nest/into-other");
  mkdirSync(outside);

  const zip = zipOf([
    { name: "door", data: outside, mode: LINK },
    { name: "door/file.txt", data: "x" },
  ]);

  expect(await unpacked(zip)).not.toBeNull();
  expect(readdirSync(outside)).toEqual([]);
});

test.each([true, false])(
  "an entry that holds more than it states stops there, deflated: %p",
  async (deflate) => {
    const data = new Uint8Array(20 * LIMIT);

    expect(await unpacked(zipOf([{ name: "big", data, deflate, states: 10 }]))).toContain(
      "more than it lists"
    );
    expect(statSync(join(into, "big")).size).toBeLessThanOrEqual(10);
  }
);

test("a zip that lists more than the limit writes nothing, empty files included", async () => {
  const big = [{ name: "big", data: new Uint8Array(LIMIT + 1), deflate: true }];
  const many = Array.from({ length: 300 }, (_, i) => ({ name: `empty-${i}`, data: "" }));
  const deep = [{ name: `${"d/".repeat(300)}file`, data: "" }];

  for (const entries of [big, many, deep]) {
    expect(await unpacked(zipOf(entries))).toContain("more than the limit");
    expect(readdirSync(into)).toEqual([]);
  }
});

test("a stopped unpacking writes no file", async () => {
  expect(
    await unpacked(zipOf([{ name: "a", data: "x" }]), LIMIT, AbortSignal.abort())
  ).not.toBeNull();
  expect(existsSync(join(into, "a")) && statSync(join(into, "a")).size > 0).toBe(false);
});
