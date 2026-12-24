/**
 * Harness availability per Host (ENG-201): whether each catalogue Harness is
 * installed, recent enough and signed in. The Daemon learns sign-in from the
 * Harness's own status command, never from its credentials (ADR 0001).
 */
import { Effect, Schema, SchemaTransformation } from "effect";
import { PermissionMode, Timestamp } from "./domain.ts";
import { HarnessKind } from "./harnesses.ts";
import { addedNullable } from "./models.ts";

/**
 * `not-installed`, `outdated` (below the catalogue's `minVersion`),
 * `needs-sign-in`, `ready`, or `unknown` when the Harness couldn't say. `unsupported`: the
 * Harness has no build for this Host's platform, so installing it isn't a fix. Only a Client that
 * announces `harness.unsupported-status` gets it; the others get `not-installed` (ENG-1787).
 */
export const HarnessStatus = Schema.Literals([
  "not-installed",
  "unsupported",
  "outdated",
  "needs-sign-in",
  "ready",
  "unknown",
]);

export type HarnessStatus = typeof HarnessStatus.Type;

const isHarnessStatus = Schema.is(HarnessStatus);

/** A status as it travels: one this build doesn't know decodes as `unknown`. */
const HarnessStatusWire = Schema.String.pipe(
  Schema.decodeTo(
    HarnessStatus,
    SchemaTransformation.transform<HarnessStatus, string>({
      decode: (status) => (isHarnessStatus(status) ? status : "unknown"),
      encode: (status) => status,
    })
  )
);

const isPermissionMode = Schema.is(PermissionMode);

/**
 * The permission modes a Harness keeps, as they travel: a mode this build doesn't
 * know is dropped, and a Daemon that doesn't say (older than ENG-1052) keeps them all.
 */
const PermissionModesWire = Schema.Array(Schema.String).pipe(
  Schema.decodeTo(
    Schema.Array(PermissionMode),
    SchemaTransformation.transform<ReadonlyArray<PermissionMode>, ReadonlyArray<string>>({
      decode: (modes) => modes.filter(isPermissionMode),
      encode: (modes) => modes,
    })
  ),
  Schema.withDecodingDefaultKey(Effect.succeed([...PermissionMode.literals])),
  Schema.withConstructorDefault(Effect.succeed([...PermissionMode.literals]))
);

/** The provider ids fx reports, never sign-in text or account identifiers. */
export const FxConnectedProviders = Schema.Array(
  Schema.String.check(Schema.isPattern(/^[a-z0-9._-]{1,64}$/))
).check(Schema.isMaxLength(16));

export class HarnessAvailability extends Schema.Class<HarnessAvailability>("HarnessAvailability")({
  harness: HarnessKind,
  status: HarnessStatusWire,
  /** The installed version, when the Harness reported one. */
  version: Schema.NullOr(Schema.String),
  /** The oldest version this Daemon's driver works with. */
  minVersion: Schema.String,
  /**
   * Set when the installed version works but is older than the one the driver
   * was tested with: that tested version, for a quiet note. Null otherwise.
   */
  olderThanTested: addedNullable(Schema.String),
  /**
   * How it's signed in, as its own status command says ("Claude Max", "ChatGPT", "API key"),
   * for "Ready · Claude Max"; null when it doesn't say. Never a credential.
   */
  signInKind: addedNullable(Schema.String),
  /** The list fx reported. Null with no valid list or for other Harnesses; absent on older Daemons. */
  connectedProviders: Schema.optionalKey(Schema.NullOr(FxConnectedProviders)),
  /** Why it isn't ready, in the Harness's words where it gave some; null when ready. */
  detail: Schema.NullOr(Schema.String),
  /**
   * The Harness's own sign-in, to run on the Host with `terminal.open` as
   * `argv`; null when it isn't installed. The binary is the one the Daemon found.
   */
  signInArgv: Schema.NullOr(Schema.Array(Schema.String)),
  /**
   * The permission modes its driver keeps (ENG-1052): a Client offers only these, and the
   * Daemon refuses a session start or mode switch to any other. All of them when absent.
   */
  permissionModes: PermissionModesWire,
}) {}

/** Every catalogue Harness this Daemon has a driver for, in catalogue order. */
export class HostHarnesses extends Schema.Class<HostHarnesses>("HostHarnesses")({
  harnesses: Schema.Array(HarnessAvailability),
  /** When the Daemon last probed; results are cached until a Client asks again. */
  checkedAt: Timestamp,
}) {}
