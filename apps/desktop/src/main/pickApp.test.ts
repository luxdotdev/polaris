import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppId } from "@polaris/protocol";
import { readBundle } from "./pickApp.ts";

/** Stands in for `plutil`: the Info.plist of `bundle` holds `entries`, and no other file exists. */
const plistOf = (bundle: string, entries: Record<string, string>) => (plist: string) =>
  Promise.resolve(plist === `${bundle}/Contents/Info.plist` ? JSON.stringify(entries) : null);

describe("readBundle", () => {
  test("reads the bundle id and prefers the display name", async () => {
    const plist = plistOf("/Applications/Ghost.app", {
      CFBundleIdentifier: "com.mitchellh.ghostty",
      CFBundleName: "ghostty",
      CFBundleDisplayName: "Ghostty",
    });

    expect(await readBundle("/Applications/Ghost.app", plist)).toEqual({
      id: AppId.make("com.mitchellh.ghostty"),
      name: "Ghostty",
    });
  });

  test("falls back to the folder's name, and answers null without a bundle id or plist", async () => {
    const trips = plistOf("/Applications/Trips.app", { CFBundleIdentifier: "dev.example.trips" });
    const nameless = plistOf("/Applications/Nameless.app", { CFBundleName: "Nameless" });

    expect(await readBundle("/Applications/Trips.app", trips)).toEqual({
      id: AppId.make("dev.example.trips"),
      name: "Trips",
    });
    expect(await readBundle("/Applications/Nameless.app", nameless)).toBeNull();
    expect(await readBundle("/Applications/Empty.app", trips)).toBeNull();
  });

  // The one test on the real plutil, whose first run on a busy Mac can take seconds (ENG-1217).
  test.skipIf(process.platform !== "darwin")(
    "reads a binary plist, as Apple's own apps ship",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "polaris-pick-"));

      try {
        const app = join(root, "Trips.app");
        const plist = join(app, "Contents", "Info.plist");

        mkdirSync(join(app, "Contents"), { recursive: true });
        writeFileSync(plist, JSON.stringify({ CFBundleIdentifier: "dev.example.trips" }));
        execFileSync("plutil", ["-convert", "binary1", plist]);

        expect(await readBundle(app)).toEqual({
          id: AppId.make("dev.example.trips"),
          name: "Trips",
        });
        expect(await readBundle(join(root, "Missing.app"))).toBeNull();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    60_000
  );
});
