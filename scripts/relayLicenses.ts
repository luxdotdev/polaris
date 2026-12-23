#!/usr/bin/env bun
/**
 * Licences of the crates in the Polaris Relay's Cargo workspace (`apps/relay/Cargo.lock`), which
 * `licenses.ts` cannot see through npm.
 *
 *   bun scripts/relayLicenses.ts audit   re-audit them into scripts/relay-licenses.json (needs cargo)
 *
 * `audit` records what `cargo metadata` says each crate declares: for every target, and those only
 * its tests and load generator use. `licenses.ts --check` needs no cargo: it fails when the audit
 * and the lockfile name different crates, and judges each licence.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";

const auditPath = join(import.meta.dir, "relay-licenses.json");

const relay = join(import.meta.dir, "../apps/relay");

/**
 * Permissive licences allowed in the relay beside `ALLOWED`: Unicode's data tables, zlib's terms,
 * and the data licence of Mozilla's root certificates. None is copyleft.
 */
export const RELAY_ALSO_ALLOWED = ["Unicode-3.0", "Zlib", "CDLA-Permissive-2.0"] as const;

export const CrateLicense = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  /** An SPDX expression, or null when the crate declares none. */
  license: Schema.NullOr(Schema.String),
});

export type CrateLicense = typeof CrateLicense.Type;

const RelayAudit = Schema.Struct({ crates: Schema.Array(CrateLicense) });

export const readRelayAudit = (): ReadonlyArray<CrateLicense> =>
  Schema.decodeUnknownSync(Schema.fromJsonString(RelayAudit))(readFileSync(auditPath, "utf8"))
    .crates;

const Lockfile = Schema.Struct({
  package: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      version: Schema.String,
      /** Absent for the workspace's own crates. */
      source: Schema.optional(Schema.String),
    })
  ),
});

/** `name@version` of every crate a Cargo.lock takes from outside its workspace. */
export const lockedCrates = (
  lockfile: string = readFileSync(join(relay, "Cargo.lock"), "utf8")
): ReadonlyArray<string> =>
  Schema.decodeUnknownSync(Lockfile)(Bun.TOML.parse(lockfile)).package.flatMap((crate) =>
    crate.source === undefined ? [] : [`${crate.name}@${crate.version}`]
  );

/** Why the relay's crates fail the gate: a stale audit, or a licence missing or not allowed. */
export const relayProblems = (
  crates: ReadonlyArray<CrateLicense>,
  locked: ReadonlyArray<string>,
  isAllowed: (license: string) => boolean
): ReadonlyArray<string> => {
  const audited = new Set(crates.map((crate) => `${crate.name}@${crate.version}`));
  const pinned = new Set(locked);
  const rerun = "run `bun scripts/relayLicenses.ts audit`";

  return [
    ...[...pinned].flatMap((id) => (audited.has(id) ? [] : [`${id} is not audited: ${rerun}`])),
    ...[...audited].flatMap((id) =>
      pinned.has(id) ? [] : [`${id} is no longer locked: ${rerun}`]
    ),
    ...crates.flatMap(({ name, version, license }) =>
      license !== null && isAllowed(license)
        ? []
        : [`${name}@${version}: ${license ?? "no licence declared"}`]
    ),
  ];
};

/** The notices section for the relay's crates. */
export const renderRelayNotices = (crates: ReadonlyArray<CrateLicense>): string =>
  `${[
    "## The Polaris Relay's crates (`apps/relay/Cargo.lock`)",
    "",
    "The relay is built from source, which cargo fetches with each crate's licence text. The list covers every target, and the crates only its tests and load generator use.",
    "",
    "| Crate | Version | Licence |",
    "|---|---|---|",
    ...crates.map(
      (crate) => `| ${crate.name} | ${crate.version} | ${crate.license ?? "unknown"} |`
    ),
  ].join("\n")}\n`;

const Metadata = Schema.Struct({
  packages: Schema.Array(
    Schema.Struct({ ...CrateLicense.fields, source: Schema.NullOr(Schema.String) })
  ),
});

const audit = () => {
  const cargo = Bun.spawnSync(["cargo", "metadata", "--locked", "--format-version", "1"], {
    cwd: relay,
    stderr: "inherit",
  });

  if (cargo.exitCode !== 0) throw new Error("cargo metadata failed");

  const crates = Schema.decodeUnknownSync(Schema.fromJsonString(Metadata))(cargo.stdout.toString())
    .packages.filter((crate) => crate.source !== null)
    // `MIT/Apache-2.0` is how crates wrote OR before Cargo took SPDX expressions.
    .map(({ name, version, license }) => ({
      name,
      version,
      license: license?.replaceAll("/", " OR ") ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

  writeFileSync(auditPath, `${JSON.stringify({ crates }, null, 2)}\n`);
  console.log(`Wrote ${auditPath} (${crates.length} crates)`);
};

if (import.meta.main) {
  if (process.argv[2] !== "audit") {
    console.error("usage: bun scripts/relayLicenses.ts audit");
    process.exit(2);
  }

  audit();
}
