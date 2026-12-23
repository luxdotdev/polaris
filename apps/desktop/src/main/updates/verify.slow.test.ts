/** The real codesign checks the seal and the signer's requirement of zips ditto packed. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { designatedRequirement, runTool, verifyMacUpdate, type Run } from "./verify.ts";
import { LINK, zipOf as zipWith } from "./zip.testing.ts";

const mac = process.platform === "darwin";

let dir = "";

const zipOf = (app: string, name: string) => {
  const zip = join(dir, name);
  const made = spawnSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zip]);

  if (made.status !== 0) throw new Error("ditto could not archive the fixture app");

  return zip;
};

/** A minimal app signed ad hoc: its designated requirement is its own code hash. */
const appOf = (name: string, id: string) => {
  const app = join(dir, name);

  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents/Resources"), { recursive: true });
  cpSync("/usr/bin/true", join(app, "Contents/MacOS/app"));
  writeFileSync(join(app, "Contents/Resources/notes.txt"), "as signed");
  writeFileSync(
    join(app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>` +
      `<key>CFBundleIdentifier</key><string>${id}</string>` +
      `<key>CFBundleExecutable</key><string>app</string>` +
      `<key>CFBundlePackageType</key><string>APPL</string></dict></plist>`
  );
  const signed = spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", app]);

  if (signed.status !== 0) throw new Error("codesign could not sign the fixture app");

  return app;
};

let SIGNED = "";

let OTHER = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "polaris-verify-"));

  if (!mac) return;
  mkdirSync(join(dir, "a"));
  mkdirSync(join(dir, "b"));
  SIGNED = appOf("a/Fixture.app", "dev.lux.polaris.fixture");
  OTHER = appOf("b/Fixture.app", "dev.lux.polaris.other");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const verify = async (
  zip: string,
  bundle: string,
  patch: {
    readonly maxUnpackedBytes?: number;
    readonly run?: Run;
    readonly signal?: AbortSignal;
    /** Runs once the zip is open, before it is checked. */
    readonly opened?: () => void;
  } = {}
) => {
  const { opened, ...input } = patch;
  const file = await open(zip, "r");

  opened?.();

  try {
    return await verifyMacUpdate({
      file,
      scratch: join(dir, "unpacked"),
      bundle,
      ...input,
    });
  } finally {
    await file.close();
  }
};

test.skipIf(!mac)("the running app's designated requirement names its signer", async () => {
  expect(await designatedRequirement(SIGNED)).toStartWith("cdhash H");
  expect(await designatedRequirement(join(dir, "Missing.app"))).toBeNull();
});

test.skipIf(!mac)(
  "an intact app from the same signer passes; another signer, a broken seal or a non-zip fail",
  async () => {
    const intact = zipOf(SIGNED, "same.zip");

    expect(await verify(intact, SIGNED)).toBe(true);
    // Validly signed, but not what the running app's requirement asks for.
    expect(await verify(intact, OTHER)).toBe(false);

    // The same app with one resource changed after signing.
    const copy = join(dir, "Fixture.app");
    cpSync(SIGNED, copy, { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(copy, "Contents/Resources/notes.txt"), "changed after signing");
    expect(await verify(zipOf(copy, "tampered.zip"), SIGNED)).toBe(false);

    writeFileSync(join(dir, "garbage.zip"), "not a zip");
    expect(await verify(join(dir, "garbage.zip"), SIGNED)).toBe(false);

    // Nothing unpacked outlives a check.
    expect(readdirSync(dir)).not.toContain("unpacked");
  },
  60_000
);

test.skipIf(!mac)(
  "entries that climb out of the folder, absolute ones and symlinks leave nothing outside it",
  async () => {
    const outside = join(dir, "outside");

    mkdirSync(outside);
    const before = readdirSync(dir).toSorted();

    const hostile = [
      { name: "../climbed.txt", data: "x" },
      { name: "../../climbed-twice.txt", data: "x" },
      { name: join(outside, "absolute.txt"), data: "x" },
      { name: "door", data: outside, mode: LINK },
      { name: "door/through-a-link.txt", data: "x" },
    ];

    writeFileSync(join(dir, "slip.zip"), zipWith(hostile));
    expect(await verify(join(dir, "slip.zip"), SIGNED)).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(dir).toSorted()).toEqual([...before, "slip.zip"].toSorted());
    expect(readdirSync(join(dir, ".."))).not.toContain("climbed-twice.txt");
  },
  60_000
);

/** The real codesign, counting its runs: one names the running app's signer, one checks the Update. */
const counted = () => {
  const ran: Array<string> = [];

  const run: Run = (file, args, stop) => {
    ran.push(file.split("/").at(-1) ?? "");

    return runTool(file, args, stop);
  };

  return { run, checks: () => ran.filter((tool) => tool === "codesign").length - 1 };
};

test.skipIf(!mac)(
  "a zip past the disk budget, by its listing or by lying about it, never reaches codesign",
  async () => {
    const intact = zipOf(SIGNED, "budget.zip");
    const small = counted();

    expect(await verify(intact, SIGNED, { maxUnpackedBytes: 16 * 1024, run: small.run })).toBe(
      false
    );
    expect(small.checks()).toBe(0);
    expect(await verify(intact, SIGNED, { maxUnpackedBytes: 64 * 1024 ** 2 })).toBe(true);

    // One entry named like an app, so only the budget stands between it and codesign.
    const lying = join(dir, "lying.zip");
    const data = new Uint8Array(20 * 1024 ** 2);
    const liar = counted();

    writeFileSync(lying, zipWith([{ name: "Big.app", data, deflate: true, states: 10 }]));
    expect(await verify(lying, SIGNED, { run: liar.run })).toBe(false);
    expect(liar.checks()).toBe(0);
    expect(readdirSync(dir)).not.toContain("unpacked");
  },
  60_000
);

test.skipIf(!mac)(
  "what is checked is the opened file, whatever its path names meanwhile",
  async () => {
    const good = zipOf(SIGNED, "swapped.zip");
    const bad = zipOf(OTHER, "other.zip");

    // Once opened, the path names another app's zip: that one is never read.
    expect(await verify(good, SIGNED, { opened: () => renameSync(bad, good) })).toBe(true);
    expect(await verify(good, SIGNED)).toBe(false);
  },
  60_000
);

test.skipIf(!mac)(
  "a zip written to during its check is refused, though what was unpacked is signed",
  async () => {
    const zip = zipOf(SIGNED, "written.zip");
    const { atime, mtime } = statSync(zip);

    const rewriting: Run = async (file, args, stop) => {
      const ran = await runTool(file, args, stop);

      if (args.includes("--verify")) {
        writeFileSync(zip, readFileSync(zip), { flag: "r+" });
        // As someone hiding the write would.
        utimesSync(zip, atime, mtime);
      }

      return ran;
    };

    expect(await verify(zip, SIGNED, { run: rewriting })).toBe(false);
    expect(await verify(zip, SIGNED)).toBe(true);
  },
  60_000
);

test.skipIf(!mac)("a closing app stops the check", async () => {
  const zip = zipOf(SIGNED, "stopped.zip");
  const run = counted();

  expect(await verify(zip, SIGNED, { signal: AbortSignal.abort(), run: run.run })).toBe(false);
  expect(run.checks()).toBe(0);
});
