/**
 * The Harness catalogue: every Harness Polaris can drive, vetted before it is
 * added (ENG-199). Adding a Harness is one entry here plus its driver in the
 * Daemon; its `harness.<kind>` capability and its kind follow from the entry.
 */
import { Schema } from "effect";
import type { HarnessStatus } from "./availability.ts";

/**
 * A Harness's kind as it travels: open, so an event naming a Harness this
 * build's catalogue doesn't list (from a newer Daemon) still decodes. Look it
 * up with `harnessEntry`; a Client shows an unknown kind by its name alone.
 */
export const HarnessKind = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/));

export type HarnessKind = typeof HarnessKind.Type;

/**
 * How a user sets a Harness up on a Host. Polaris only drives Harnesses the user
 * already has: it never installs one or signs in for the user (ADR 0001).
 */
export interface HarnessSetup {
  /** One line for a host where the Harness is not installed. */
  readonly install: string;
  /** Manual update instructions when there is no setup guide. */
  readonly update?: string;
  /** One line for a host where it is installed but not signed in. */
  readonly signIn: string;
  /** The argv that starts its own sign-in, run in a Harness terminal on the Host. */
  readonly signInCommand: ReadonlyArray<string>;
  /** The vendor's human-readable setup guide, when available. */
  readonly docsUrl?: string;
}

export interface HarnessEntry<K extends string = string> {
  readonly kind: K;
  /** The product name, as the vendor writes it. */
  readonly name: string;
  /** The capability a Daemon announces in `hello` when it has this Harness's driver. */
  readonly capability: `harness.${K}`;
  /**
   * The version its driver was built and tested against. An install between
   * `minVersion` and this one works, with a quiet "older than tested" note.
   */
  readonly testedVersion: string;
  /** The oldest version its driver works with; older installs report `outdated`. */
  readonly minVersion: string;
  readonly setup: HarnessSetup;
}

const entry = <const K extends string>(
  kind: K,
  details: Omit<HarnessEntry<K>, "kind" | "capability">
): HarnessEntry<K> => ({ kind, capability: `harness.${kind}`, ...details });

export const HARNESS_CATALOGUE = [
  entry("claude", {
    name: "Claude Code",
    // The Claude Code the pinned Agent SDK is built for (`claudeCodeVersion`).
    testedVersion: "2.1.283",
    // Every flag and control request the driver uses exists in 2.1.272 (availability README).
    minVersion: "2.1.0",
    setup: {
      install: "Claude Code isn't installed on this host. See its setup guide.",
      signIn: "Sign in to Claude Code in its own terminal.",
      signInCommand: ["claude", "auth", "login"],
      docsUrl: "https://code.claude.com/docs/en/setup",
    },
  }),
  entry("codex", {
    name: "Codex",
    // The codex-cli the app-server bindings were generated from.
    testedVersion: "0.158.0",
    // Unknown params are ignored by older app-servers; see the availability README.
    minVersion: "0.154.0",
    setup: {
      install: "Codex isn't installed on this host. See its setup guide.",
      signIn: "Sign in to Codex in its own terminal.",
      signInCommand: ["codex", "login"],
      docsUrl: "https://developers.openai.com/codex/cli",
    },
  }),
  entry("opencode", {
    name: "OpenCode",
    // The opencode the server types in the Daemon's `opencode/generated/` came from.
    testedVersion: "2.4.3",
    // The driver speaks OpenCode 2's `/api` only (ADR 0118): an OpenCode 1 is outdated.
    minVersion: "2.4.3",
    setup: {
      install: "OpenCode isn't installed on this host. See its setup guide.",
      signIn:
        "Connect a provider to OpenCode in its own terminal. Its free models work without one.",
      signInCommand: ["opencode", "auth", "login"],
      docsUrl: "https://opencode.ai/docs",
    },
  }),
  // Driven through the Agent Client Protocol (ACP v1).
  entry("antigravity", {
    name: "Antigravity CLI",
    testedVersion: "1.5.21",
    // The release the driver was built against: `agy acp`'s modes and config options (ADR 0118).
    minVersion: "1.5.21",
    setup: {
      install: "Antigravity CLI isn't installed on this host. See its setup guide.",
      signIn: "Sign in to Antigravity CLI in its own terminal: run agy and pick how to sign in.",
      signInCommand: ["agy"],
      docsUrl: "https://antigravity.google/docs/cli/getting-started",
    },
  }),
  entry("copilot", {
    name: "GitHub Copilot CLI",
    testedVersion: "1.0.89",
    // The first general-availability release; ACP, session load and effort predate it.
    minVersion: "1.0.0",
    setup: {
      install: "GitHub Copilot CLI isn't installed on this host. See its setup guide.",
      signIn: "Sign in to GitHub Copilot CLI in its own terminal.",
      signInCommand: ["copilot", "login"],
      docsUrl: "https://docs.github.com/en/copilot/how-tos/copilot-cli",
    },
  }),
  // Versions are dates with a build hash (`2026.12.01-2cce722`); the hash isn't compared.
  entry("cursor", {
    name: "Cursor CLI",
    testedVersion: "2026.12.01",
    minVersion: "2026.12.01",
    setup: {
      install: "Cursor CLI isn't installed on this host. See its setup guide.",
      signIn: "Sign in to Cursor CLI in its own terminal.",
      signInCommand: ["cursor-agent", "login"],
      docsUrl: "https://cursor.com/docs/cli/overview",
    },
  }),
  entry("fx", {
    name: "fx",
    testedVersion: "0.0.18",
    minVersion: "0.0.18",
    setup: {
      install: "Install fx on this host with curl -fsSL https://fx.sh/setup.sh | bash.",
      signIn: "Run fx login on this host to connect a provider.",
      signInCommand: ["fx", "login"],
      docsUrl: "https://fx.sh/docs",
    },
  }),
  entry("muse", {
    name: "Muse Code",
    testedVersion: "1.4.28",
    minVersion: "1.4.28",
    setup: {
      install:
        "Install Muse Code on this host with Meta's launcher at api.meta.ai/muse-launcher.sh.",
      update: "Update Muse Code on this host with Meta's launcher at api.meta.ai/muse-launcher.sh.",
      signIn: "Run muse login on this host to sign in.",
      signInCommand: ["muse", "login"],
    },
  }),
] as const;

/** Plain-text guidance when the vendor has no setup guide. */
export const manualHarnessSetup = (
  setup: HarnessSetup | undefined,
  status: HarnessStatus
): string | null => {
  if (setup === undefined || setup.docsUrl !== undefined) return null;

  if (status === "not-installed") return setup.install;

  return status === "outdated" ? (setup.update ?? null) : null;
};

/** The kinds this build's catalogue lists. */
export type KnownHarnessKind = (typeof HARNESS_CATALOGUE)[number]["kind"];

export const KNOWN_HARNESS_KINDS: ReadonlyArray<KnownHarnessKind> = HARNESS_CATALOGUE.map(
  (harness) => harness.kind
);

export const harnessEntry = (kind: HarnessKind): HarnessEntry | undefined =>
  HARNESS_CATALOGUE.find((harness) => harness.kind === kind);

export const isKnownHarness = (kind: HarnessKind): kind is KnownHarnessKind =>
  harnessEntry(kind) !== undefined;
