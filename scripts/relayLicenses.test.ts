import { describe, expect, test } from "bun:test";
import { ALLOWED, isAllowed } from "./licenses.ts";
import { lockedCrates, RELAY_ALSO_ALLOWED, relayProblems } from "./relayLicenses.ts";

const allowed = (license: string) =>
  isAllowed(license, new Set([...ALLOWED, ...RELAY_ALSO_ALLOWED]));

const crate = (name: string, license: string | null) => ({ name, version: "1.0.0", license });

describe("relayProblems", () => {
  test("passes permissive crates and names a copyleft or undeclared one", () => {
    const crates = [
      crate("tables", "(MIT OR Apache-2.0) AND Unicode-3.0"),
      crate("either", "MIT OR Apache-2.0 OR LGPL-2.1-or-later"),
      crate("copyleft", "GPL-3.0-only"),
      crate("both", "MIT AND LGPL-2.1-or-later"),
      crate("mystery", null),
    ];

    const locked = crates.map(({ name }) => `${name}@1.0.0`);

    expect(relayProblems(crates, locked, allowed)).toEqual([
      "copyleft@1.0.0: GPL-3.0-only",
      "both@1.0.0: MIT AND LGPL-2.1-or-later",
      "mystery@1.0.0: no licence declared",
    ]);
  });

  test("a crate added, removed or updated since the audit fails until it runs again", () => {
    const locked = ["kept@1.0.0", "updated@1.0.1", "added@1.0.0"];
    const audited = [crate("kept", "MIT"), crate("updated", "MIT"), crate("removed", "MIT")];
    const rerun = "run `bun scripts/relayLicenses.ts audit`";

    expect(relayProblems(audited, locked, allowed)).toEqual([
      `updated@1.0.1 is not audited: ${rerun}`,
      `added@1.0.0 is not audited: ${rerun}`,
      `updated@1.0.0 is no longer locked: ${rerun}`,
      `removed@1.0.0 is no longer locked: ${rerun}`,
    ]);
  });
});

test("lockedCrates reads registry and git crates, and leaves out the workspace's own", () => {
  const lockfile = `version = 4

[[package]]
name = "polaris-relay"
version = "0.0.0"
dependencies = ["bytes"]

[[package]]
name = "bytes"
version = "1.2.3"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "00"

[[package]]
name = "tear-pbt"
version = "0.1.0"
source = "git+https://github.com/anomalyco/tear?rev=ab#ab"
`;

  expect(lockedCrates(lockfile)).toEqual(["bytes@1.2.3", "tear-pbt@0.1.0"]);
});
