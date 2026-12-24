/**
 * The Reviewer's Codex thread runs under a permission profile that reads only its checkout
 * (plus what a shell needs), never the legacy `read-only` sandbox, which reads the whole disk,
 * and with no tool that runs outside it. See docs/adr/0055-the-reviewer-reads-only-its-checkout.md.
 */
import { Effect, Option, Schema } from "effect";
import { isWithin } from "../../files/fs.ts";
import { type ReadConfinement, readConfinement } from "../confinement.ts";
import type * as Gen from "./generated/index.ts";
import type { HarnessError } from "../HarnessDriver.ts";
import type { ThreadResponse } from "./protocol.ts";
import { codexError } from "./RpcConnection.ts";
import { appServerExecutable } from "./executable.ts";

/** Verified on codex-cli 0.162.1; the bindings Polaris is generated from (0.159.2) carry profiles. */
export const PROFILE_MIN_VERSION = "0.159.2";

/** A server or plugin by name; only its name matters here. */
const Toggle = Schema.Struct({ enabled: Schema.optionalKey(Schema.NullOr(Schema.Boolean)) });

const Named = Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Toggle)));

/** A permission profile by name; what it grants is never read, only that the name is taken. */
const Profiles = Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)));

/** The part of `config/read`'s answer that names what runs outside the sandbox. */
const EffectiveConfig = Schema.Struct({
  config: Schema.Struct({ mcp_servers: Named, plugins: Named, permissions: Profiles }),
});

const decodeEffective = Schema.decodeUnknownOption(EffectiveConfig);

export type Effective = typeof EffectiveConfig.Type;

const disabled = (named: Readonly<Record<string, typeof Toggle.Type>> | null | undefined) =>
  Object.fromEntries(Object.keys(named ?? {}).map((name) => [name, { enabled: false }]));

/**
 * MCP servers, plugins, apps, hooks and browser or computer use run outside the sandbox, memories
 * hold other sessions' content, and web search reaches the network: a Reviewer has none of them.
 */
const outsideTools = ({ config }: Effective) => ({
  mcp_servers: disabled(config.mcp_servers),
  plugins: disabled(config.plugins),
  "features.apps": false,
  "features.plugins": false,
  "features.hooks": false,
  "features.memories": false,
  "features.browser_use": false,
  "features.computer_use": false,
  "features.tool_suggest": false,
  web_search: "disabled",
});

/**
 * Codex's own binary, which its Linux sandbox runs first inside bubblewrap; often under home
 * (`~/.codex/packages`, `~/.npm-global`), which the profile closes. Only the file, never its dir.
 */
const readableExecutable = (confinement: ReadConfinement, executable: string | null) =>
  executable === null || confinement.hidden.some((path) => isWithin(path, executable))
    ? []
    : [executable];

/**
 * A name no layer of the user's or the checkout's Codex config has, so nothing in them merges
 * into what Polaris sends under it: a table of that name would add entries to ours (ADR 0119).
 */
export const freshName = (prefix: string, taken: ReadonlyArray<string>): string => {
  const name = `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

  return taken.includes(name) ? freshName(prefix, taken) : name;
};

/** The one sandbox policy Codex reports for a profile that writes nothing. */
const READ_ONLY: Gen.SandboxPolicy["type"] = "readOnly";

/** Who a read-only thread is for. */
type ReadOnlyRole = "reviewer" | "inspector";

/** What Codex's answer to `thread/start` or `thread/resume` says holds the thread. */
type ReportedConfinement = Pick<typeof ThreadResponse.Type, "sandbox" | "activePermissionProfile">;

const UPDATE_CODEX = `Update Codex to ${PROFILE_MIN_VERSION} or later, then try again.`;

const CHECK_CONFIG =
  "Check the Codex config of this checkout and of this user for permission overrides.";

/**
 * Why a started thread isn't held as `asked`, or null; what Codex doesn't say counts as a
 * difference. A thread still loaded elsewhere keeps the profile it had, so it differs too.
 */
export const confinementRefusal = (
  asked: Pick<ThreadSandboxing, "role" | "config">,
  { sandbox, activePermissionProfile: active }: ReportedConfinement
): string | null => {
  if (asked.role === null || asked.config === null) return null;
  const thread = `the ${asked.role}'s thread`;

  if (sandbox === undefined)
    return `Codex didn't say which sandbox ${thread} has, so it was closed. ${UPDATE_CODEX}`;

  if (sandbox.type !== READ_ONLY)
    return `Codex started ${thread} with a ${sandbox.type} sandbox, so it was closed. ${CHECK_CONFIG}`;

  if (sandbox.networkAccess === undefined)
    return `Codex didn't say whether ${thread} has network access, so it was closed. ${UPDATE_CODEX}`;

  if (sandbox.networkAccess !== false)
    return `Codex started ${thread} with network access, so it was closed. ${CHECK_CONFIG}`;

  if (active === undefined)
    return `Codex didn't say which permission profile ${thread} has, so it was closed. ${UPDATE_CODEX}`;

  return active?.id === asked.config.default_permissions && (active.extends ?? null) === null
    ? null
    : `Codex started ${thread} under another permission profile than Polaris asked for, so it was closed. Close it in any other Codex window, then try again. ${CHECK_CONFIG}`;
};

/** `thread/start`'s `config` for a read-only thread: the profile, chosen by default. */
export const reviewerConfig = (
  confinement: ReadConfinement,
  effective: Effective,
  executable: string | null,
  profile: string
) => ({
  ...outsideTools(effective),
  default_permissions: profile,
  permissions: {
    [profile]: {
      filesystem: {
        ":minimal": "read",
        // `:minimal` alone lets a command read and write every /tmp.
        ":slash_tmp": "deny",
        ":tmpdir": "deny",
        ...Object.fromEntries(
          [
            confinement.root,
            ...confinement.shellRoots,
            ...readableExecutable(confinement, executable),
          ].map((path) => [path, "read"])
        ),
        ...Object.fromEntries(confinement.hidden.map((path) => [path, "deny"])),
      },
    },
  },
  // Only `core` variables (PATH, HOME, USER, SHELL, TMPDIR…), so no key or token reaches a command.
  "shell_environment_policy.inherit": "core",
  "shell_environment_policy.set": confinement.shellEnv,
});

/** The app-server's version from `initialize`'s `userAgent` ("polaris/0.162.1 (Mac OS …)"). */
export const versionOfUserAgent = (userAgent: string): string | null =>
  userAgent.match(/^[^/\s]+\/(\d+\.\d+\.\d+)/)?.[1] ?? null;

/** Whether this app-server can hold a thread to a permission profile; unknown is no. */
export const confinesReads = (userAgent: string): boolean => {
  const version = versionOfUserAgent(userAgent);

  return version !== null && Bun.semver.order(version, PROFILE_MIN_VERSION) >= 0;
};

/** How a thread is sandboxed: by its permission mode's `sandbox`, or (read-only) by the profile. */
export interface ThreadSandboxing {
  /** Null for a thread that may write; else Codex must report it held as asked (`confinementRefusal`). */
  readonly role: ReadOnlyRole | null;
  readonly mode: { readonly sandbox?: Gen.SandboxMode };
  readonly config: ReturnType<typeof reviewerConfig> | null;
  /** The MCP server names the user's and the checkout's config already use. */
  readonly servers: ReadonlyArray<string>;
}

/**
 * A read-only thread gets the profile and no mode (Codex refuses both). An app-server too old
 * for profiles would fall back to the user's own sandbox, so that session doesn't start.
 */
export const threadSandboxing = (options: {
  readonly readOnly: boolean | undefined;
  /** An Inspector's thread; any other read-only one is the Reviewer's. */
  readonly inspector?: boolean;
  readonly sandbox: Gen.SandboxMode;
  readonly userAgent: string;
  readonly cwd: string;
  /** Where the app-server's pid is recorded: on Linux its sandbox runs that process's binary. */
  readonly appServerState?: string;
  /** `config/read` for `cwd`: the user's and the project's layers, merged. */
  readonly readConfig: Effect.Effect<unknown, HarnessError>;
}) =>
  Effect.gen(function* () {
    if (options.readOnly !== true)
      return {
        role: null,
        mode: { sandbox: options.sandbox },
        config: null,
        servers: [],
      } satisfies ThreadSandboxing;

    if (!confinesReads(options.userAgent))
      return yield* codexError(
        `Codex ${versionOfUserAgent(options.userAgent) ?? "of an unknown version"} can't keep the reviewer to its checkout. Update Codex to ${PROFILE_MIN_VERSION} or later.`
      );
    const answer = yield* Effect.option(options.readConfig);
    const effective = Option.flatMap(answer, decodeEffective);

    // Without the list Polaris can't turn the user's MCP servers off, so the session doesn't start.
    if (Option.isNone(effective))
      return yield* codexError("Codex didn't say which tools the reviewer would have.");

    const confinement = yield* Effect.tryPromise({
      try: () => readConfinement(options.cwd),
      catch: (cause) => codexError("Could not keep the reviewer to its checkout", cause),
    });

    const { permissions, mcp_servers: servers } = effective.value.config;

    const role = options.inspector === true ? "inspector" : "reviewer";

    return {
      role,
      mode: {},
      servers: Object.keys(servers ?? {}),
      config: reviewerConfig(
        confinement,
        effective.value,
        options.appServerState === undefined ? null : appServerExecutable(options.appServerState),
        freshName(`polaris_${role}`, Object.keys(permissions ?? {}))
      ),
    } satisfies ThreadSandboxing;
  });
