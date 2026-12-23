/**
 * Probes one Harness on this Host: its binary's `--version`, then its own sign-in status.
 * Polaris never reads credentials (ADR 0001) or imports a driver (ENG-196).
 */
import { findExecutable, hasDirectory, pathOf } from "../../platform/executable.ts";
import { collectUntilRetired, runOwnedCommand } from "../../platform/reaper/command.ts";
import { spawnOwnedProcess } from "../../platform/reaper/index.ts";
import { isWindowsBaseKey, repositoryChild } from "../../service/childEnv.ts";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, win32 } from "node:path";
import {
  FxConnectedProviders,
  HarnessAvailability,
  type HarnessEntry,
  type HarnessStatus,
  type KnownHarnessKind,
} from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import {
  ANTIGRAVITY,
  type AcpHarness,
  COPILOT,
  CURSOR,
  FX,
  MUSE,
  MUSE_PROCESS_ENV,
} from "../acp/harnesses.ts";
import { driverCapabilities, keptModes } from "../capabilities.ts";

/** The environment a probe resolves binaries and homes from (the Daemon's by default). */
export type ProbeEnv = Readonly<Record<string, string | undefined>>;

export interface RunResult {
  /** Null when the command did not reach a normal exit. */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly failure?: ProbeFailure;
}

type ProbeFailure =
  | "could not start"
  | "timed out"
  | "was interrupted"
  | "was terminated"
  | "exceeded the output limit"
  | "could not be read";

interface SignInState {
  readonly status: Extract<HarnessStatus, "ready" | "needs-sign-in" | "unknown">;
  readonly detail: string | null;
  /** How it's signed in, when its status command says ("Claude Max", "ChatGPT"). */
  readonly kind?: string | null;
  readonly connectedProviders?: (typeof FxConnectedProviders)["Type"];
}

interface Prober {
  /** Overrides the binary on PATH (launchd / systemd PATHs often lack nvm or Homebrew). */
  readonly binaryEnv: string;
  readonly binary: string;
  /** This Harness's config and no-update variables, on top of the allowlist. */
  readonly probeEnv: (env: ProbeEnv) => ProbeEnv;
  /** A variable `--version` gets pointed at an empty scratch directory (see `../acp/harnesses.ts`). */
  readonly scratchHomeEnv?: string | null;
  readonly signIn: (path: string, env: ProbeEnv) => Effect.Effect<SignInState>;
}

const PROBE_TIMEOUT_MS = 5_000;

const OUTPUT_LIMIT = 64 * 1024;

const BASE_ENV: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LANG",
  "LANGUAGE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LC_ALL",
  "LC_ADDRESS",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_IDENTIFICATION",
  "LC_MEASUREMENT",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NAME",
  "LC_NUMERIC",
  "LC_PAPER",
  "LC_TELEPHONE",
  "LC_TIME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
]);

const home = (env: ProbeEnv): string => env.HOME || homedir();

const absoluteProbePath = (path: string): string => {
  const entries = path.split(delimiter);

  if (process.platform !== "win32") return entries.filter(isAbsolute).join(delimiter);

  return entries
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => win32.isAbsolute(entry) && win32.parse(entry).root.length > 1)
    .join(delimiter);
};

const baseProbeEnv = (env: ProbeEnv): ProbeEnv => {
  const allowed = new Map<string, string>();

  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !(BASE_ENV.has(key) || isWindowsBaseKey(key))) continue;
    const name = process.platform === "win32" ? key.toUpperCase() : key;

    allowed.set(key, name === "PATH" ? absoluteProbePath(value) : value);
  }

  allowed.set("HOME", home(env));

  const child = repositoryChild(Object.fromEntries(allowed));

  if (process.platform !== "win32" && !child.PATH) child.PATH = "/usr/bin:/bin";

  return child;
};

class ProbeOutputLimit extends Error {}

const readOutput = async (reader: {
  read(): Promise<{ done: true; value?: unknown } | { done?: false; value: Uint8Array }>;
}): Promise<string> => {
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";

  while (true) {
    const next = await reader.read();

    if (next.done) return text + decoder.decode();
    size += next.value.byteLength;

    if (size > OUTPUT_LIMIT) throw new ProbeOutputLimit();
    text += decoder.decode(next.value, { stream: true });
  }
};

const failedRun = (failure: ProbeFailure): RunResult => ({
  exitCode: null,
  stdout: "",
  stderr: "",
  failure,
});

const startProbe = async (
  argv: ReadonlyArray<string>,
  env: ProbeEnv,
  signal: AbortSignal,
  lookupEnv: ProbeEnv,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<RunResult> => {
  const owned = spawnOwnedProcess(
    argv,
    {
      cwd: home(env),
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
    lookupEnv
  );

  const { child } = owned;
  const out = child.stdout.getReader();
  const err = child.stderr.getReader();

  try {
    return await collectUntilRetired(
      owned,
      { signal, timeoutMs },
      async () => {
        const [stdout, stderr, code] = await Promise.all([
          readOutput(out),
          readOutput(err),
          child.exited,
        ]);

        return child.signalCode === null
          ? { exitCode: code, stdout, stderr }
          : { ...failedRun("was terminated"), stderr };
      },
      (reason) => failedRun(reason === "could not retire" ? "could not be read" : reason)
    );
  } catch (cause) {
    return failedRun(
      cause instanceof ProbeOutputLimit ? "exceeded the output limit" : "could not be read"
    );
  } finally {
    await Promise.allSettled([out.cancel(), err.cancel()]);
  }
};

// Only baseProbeEnv and the selected Prober populate the child environment.
const runCommand = (
  argv: ReadonlyArray<string>,
  env: ProbeEnv,
  lookupEnv: ProbeEnv = env,
  timeoutMs = PROBE_TIMEOUT_MS
): Effect.Effect<RunResult> =>
  runOwnedCommand(
    (signal) => startProbe(argv, env, signal, lookupEnv, timeoutMs),
    () => failedRun("could not start")
  );

/** Runs one probe command in the user's home directory; never fails. */
export const runProbe = (
  argv: ReadonlyArray<string>,
  env: ProbeEnv,
  timeoutMs = PROBE_TIMEOUT_MS
): Effect.Effect<RunResult> =>
  Effect.suspend(() => runCommand(argv, baseProbeEnv(env), env, timeoutMs));

/** Run Muse's machine-readable allowance command, independently of its sign-in probe. */
export const runMuseUsageJson = (path: string): Effect.Effect<RunResult> =>
  Effect.suspend(() =>
    runCommand([path, "usage", "--json"], { ...baseProbeEnv(process.env), ...MUSE_PROCESS_ENV })
  );

const failureDetail = (command: string, run: RunResult, noAnswer: string) => {
  if (run.exitCode === null) return `\`${command}\` ${run.failure ?? "failed"}`;

  if (run.exitCode !== 0) return `\`${command}\` exited with code ${run.exitCode}`;

  return `\`${command}\` ${noAnswer}`;
};

const VERSION_NUMBER = "(?:0|[1-9][0-9]{0,3})";

const RELEASE = `${VERSION_NUMBER}(?:\\.${VERSION_NUMBER}){2}`;

const PLAIN_RELEASE = new RegExp(`^(${RELEASE})$`);

const VERSION_FORMATS: Record<KnownHarnessKind, RegExp> = {
  claude: new RegExp(`^(${RELEASE})(?: \\(Claude Code\\))?$`),
  codex: new RegExp(`^(?:codex-cli )?(${RELEASE}(?:-(?:alpha|beta|rc)\\.${VERSION_NUMBER})?)$`),
  opencode: new RegExp(`^(?:opencode v?)?(${RELEASE})$`),
  copilot: new RegExp(`^(?:GitHub Copilot CLI )?(${RELEASE})\\.?$`),
  cursor: /^(\d{4}\.\d{1,2}\.\d{1,2})(?:-[0-9a-f]{7})?$/,
  fx: PLAIN_RELEASE,
  antigravity: PLAIN_RELEASE,
  muse: new RegExp(`^Muse Code (${RELEASE})(?: \\(${RELEASE}-R[0-9]+(?:\\.[0-9]+)?\\))?$`),
};

/** Accept only known CLI formats; never return arbitrary suffixes or a Cursor build hash. */
export const parseVersion = (text: string, kind: KnownHarnessKind): string | null => {
  const version = kind === "copilot" ? text.split(/\r?\n/, 1)[0] : text;

  return VERSION_FORMATS[kind].exec(version?.trim() ?? "")?.[1] ?? null;
};

const DATED = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/;

/** Date versions compare numerically even when the month or day has a leading zero. */
const comparable = (version: string): string => {
  const dated = DATED.exec(version);

  return dated === null ? version : dated.slice(1, 4).map(Number).join(".");
};

/** Orders two versions as `Bun.semver.order` does, with dated versions compared by date. */
export const compareVersions = (a: string, b: string): -1 | 0 | 1 =>
  Bun.semver.order(comparable(a), comparable(b));

const readVersion = (run: RunResult, entry: HarnessEntry<KnownHarnessKind>) => {
  if (run.exitCode !== 0) return null;
  const version = parseVersion(run.stdout, entry.kind);

  if (version === null) return null;

  try {
    return { version, belowMinimum: compareVersions(version, entry.minVersion) < 0 };
  } catch {
    return null;
  }
};

const ClaudeAuthStatus = Schema.fromJsonString(
  Schema.Struct({
    loggedIn: Schema.Boolean,
    authMethod: Schema.optional(Schema.NullOr(Schema.String)),
    apiProvider: Schema.optional(Schema.NullOr(Schema.String)),
    subscriptionType: Schema.optional(Schema.NullOr(Schema.String)),
  })
);

const PROVIDERS = new Map([
  ["bedrock", "Amazon Bedrock"],
  ["vertex", "Google Vertex AI"],
  ["foundry", "Microsoft Foundry"],
]);

const CLAUDE_PLANS = new Map([
  ["free", "Claude Free"],
  ["pro", "Claude Pro"],
  ["max", "Claude Max"],
  ["team", "Claude Team"],
  ["enterprise", "Claude Enterprise"],
]);

/** A public sign-in classification, never a label copied from the status command. */
export const claudeSignInKind = (status: typeof ClaudeAuthStatus.Type): string | null => {
  if (!status.loggedIn) return null;
  const provider = status.apiProvider ?? "firstParty";

  if (provider !== "firstParty") return PROVIDERS.get(provider) ?? null;

  if (status.subscriptionType) return CLAUDE_PLANS.get(status.subscriptionType) ?? null;

  return status.authMethod === "api_key" ? "API key" : null;
};

/** "Logged in using ChatGPT" → "ChatGPT"; "…using an API key - sk-…" → "API key" (never the key). */
export const codexSignInKind = (output: string): string | null => {
  for (const line of output.split(/\r?\n/)) {
    if (/^logged in using chatgpt$/i.test(line)) return "ChatGPT";

    if (/^logged in using (?:an? )?api key(?: - .+)?$/i.test(line)) return "API key";
  }

  return null;
};

const decodeClaudeAuth = Schema.decodeUnknownOption(ClaudeAuthStatus);

/**
 * Claude Code: `claude auth status --json`. On a Host where Claude Code has
 * never run it creates `~/.claude.json`, so there it isn't run at all.
 */
const claude: Prober = {
  binaryEnv: "POLARIS_CLAUDE",
  binary: "claude",
  probeEnv: (env) => ({
    CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  }),
  signIn: (path, env) =>
    Effect.gen(function* () {
      const config = env.CLAUDE_CONFIG_DIR
        ? join(env.CLAUDE_CONFIG_DIR, ".claude.json")
        : join(home(env), ".claude.json");

      if (!existsSync(config))
        return { status: "needs-sign-in", detail: "Claude Code hasn't been run on this host yet" };
      const result = yield* runCommand([path, "auth", "status", "--json"], env);

      return Option.match(decodeClaudeAuth(result.stdout), {
        onNone: (): SignInState => ({
          status: "unknown",
          detail: failureDetail("claude auth status", result, "gave no sign-in answer"),
        }),
        onSome: (status): SignInState =>
          status.loggedIn
            ? { status: "ready", detail: null, kind: claudeSignInKind(status) }
            : { status: "needs-sign-in", detail: "not signed in" },
      });
    }),
};

const codexHome = (env: ProbeEnv): string => env.CODEX_HOME || join(home(env), ".codex");

/**
 * Codex: `codex login status` (exit 0 signed in, "Not logged in" otherwise).
 * `CODEX_HOME` is always passed explicitly: Codex then never creates it.
 */
const codex: Prober = {
  binaryEnv: "POLARIS_CODEX",
  binary: "codex",
  probeEnv: (env) => ({ CODEX_HOME: codexHome(env) }),
  signIn: (path, env) =>
    Effect.gen(function* () {
      if (!existsSync(codexHome(env)))
        return { status: "needs-sign-in", detail: "Codex hasn't been run on this host yet" };
      const result = yield* runCommand([path, "login", "status"], env);

      if (result.exitCode === 0)
        return {
          status: "ready",
          detail: null,
          kind: codexSignInKind(`${result.stdout}\n${result.stderr}`),
        };

      if (/not logged in/i.test(`${result.stderr}\n${result.stdout}`))
        return { status: "needs-sign-in", detail: "not signed in" };

      return {
        status: "unknown",
        detail: failureDetail("codex login status", result, "gave no sign-in answer"),
      };
    }),
};

const opencodeScratch = join(tmpdir(), "polaris-opencode-probe");

/**
 * OpenCode: `--version` only, with XDG directories in a scratch dir (it creates
 * them on any run). It needs no sign-in: its free models work without a provider.
 */
const opencode: Prober = {
  binaryEnv: "POLARIS_OPENCODE",
  binary: "opencode",
  probeEnv: () => ({
    XDG_DATA_HOME: join(opencodeScratch, "data"),
    XDG_CONFIG_HOME: join(opencodeScratch, "config"),
    XDG_STATE_HOME: join(opencodeScratch, "state"),
    XDG_CACHE_HOME: join(opencodeScratch, "cache"),
  }),
  signIn: () => Effect.succeed({ status: "ready", detail: null }),
};

/**
 * Fallback for an ACP Harness without a status command: a Host where it has
 * never run needs sign-in, and otherwise it's `unknown`.
 */
const acpProber = (harness: AcpHarness, name: string): Prober => ({
  binaryEnv: harness.binaryEnv,
  binary: harness.binary,
  probeEnv: () => ({}),
  scratchHomeEnv: harness.scratchHomeEnv,
  signIn: (_path, env) =>
    Effect.succeed(
      existsSync(harness.configDir(env, home(env)))
        ? { status: "unknown", detail: `${name} reports its sign-in when a session starts` }
        : { status: "needs-sign-in", detail: `${name} hasn't been run on this host yet` }
    ),
});

/**
 * Cursor CLI: `cursor-agent status` prints "Logged in as <email>" or "Not logged in", exiting 0
 * either way. Only that is read; the email is never kept. Not run where it has never run.
 */
const cursor: Prober = {
  ...acpProber(CURSOR, "Cursor CLI"),
  probeEnv: (env) => ({ CURSOR_CONFIG_DIR: env.CURSOR_CONFIG_DIR }),
  signIn: (path, env) =>
    Effect.gen(function* () {
      if (!existsSync(CURSOR.configDir(env, home(env))))
        return { status: "needs-sign-in", detail: "Cursor CLI hasn't been run on this host yet" };
      const result = yield* runCommand([path, "status"], env);
      const output = `${result.stdout}\n${result.stderr}`;

      if (/not logged in/i.test(output))
        return { status: "needs-sign-in", detail: "not signed in" };

      if (result.exitCode === 0 && /logged in/i.test(output))
        return { status: "ready", detail: null };

      return {
        status: "unknown",
        detail: failureDetail("cursor-agent status", result, "gave no sign-in answer"),
      };
    }),
};

const decodeFxStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      connected_providers: Schema.optionalKey(
        Schema.Array(Schema.Literals(["codex", "gateway", "grok"])).check(Schema.isMaxLength(16))
      ),
      auth: Schema.optionalKey(Schema.String),
    })
  )
);

const ready: SignInState = { status: "ready", detail: null };

const signedOut: SignInState = { status: "needs-sign-in", detail: "not signed in" };

const fx: Prober = {
  ...acpProber(FX, "fx"),
  probeEnv: (env) => ({ FX_HOME: env.FX_HOME }),
  signIn: (path, env) =>
    Effect.gen(function* () {
      const result = yield* runCommand([path, "status", "--json"], env);
      const decoded = result.exitCode === 0 ? decodeFxStatus(result.stdout) : Option.none();

      if (Option.isSome(decoded)) {
        const providers = decoded.value.connected_providers;

        if (providers !== undefined)
          return {
            ...(providers.length > 0 ? ready : signedOut),
            connectedProviders: [...new Set(providers)],
          };

        if (decoded.value.auth === "missing") return signedOut;
      }

      return { status: "unknown", detail: "`fx status --json` gave no sign-in answer" };
    }),
};

const decodeAgySuccess = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ status: Schema.Literal("SUCCESS") }))
);

const isAgySignInError = Schema.is(
  Schema.Literal(
    "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in."
  )
);

const antigravityHasRun = (env: ProbeEnv) => existsSync(ANTIGRAVITY.configDir(env, home(env)));

const antigravity: Prober = {
  ...acpProber(ANTIGRAVITY, "Antigravity CLI"),
  signIn: (path, env) =>
    Effect.gen(function* () {
      if (!antigravityHasRun(env))
        return {
          status: "needs-sign-in",
          detail: "Antigravity CLI hasn't been run on this host yet",
        };

      const result = yield* runCommand([path, "usage", "--json"], env);

      if (result.exitCode === 0 && Option.isSome(decodeAgySuccess(result.stdout))) return ready;

      if (
        result.exitCode === 1 &&
        result.stdout.trim() === "" &&
        isAgySignInError(result.stderr.trim())
      )
        return signedOut;

      return { status: "unknown", detail: "`agy usage --json` gave no sign-in answer" };
    }),
};

const muse: Prober = {
  ...acpProber(MUSE, "Muse Code"),
  probeEnv: () => MUSE_PROCESS_ENV,
  signIn: (path, env) =>
    Effect.map(runCommand([path, "usage"], env), (result): SignInState => {
      if (result.exitCode === 0 && /^Tier: Muse Code .+$/m.test(result.stdout)) return ready;

      if (
        result.exitCode === 1 &&
        result.stderr.trim() === "muse usage: not logged in: run `muse login` first"
      )
        return signedOut;

      return {
        status: "unknown",
        detail: failureDetail("muse usage", result, "gave no sign-in answer"),
      };
    }),
};

const PROBERS: Record<KnownHarnessKind, Prober> = {
  claude,
  codex,
  opencode,
  antigravity,
  copilot: {
    ...acpProber(COPILOT, "GitHub Copilot CLI"),
    probeEnv: (env) => ({ COPILOT_HOME: env.COPILOT_HOME }),
  },
  cursor,
  fx,
  muse,
};

/** Finds a Harness on the absolute PATH, or at the user's explicit override. */
export const harnessBinary = (kind: KnownHarnessKind, env: ProbeEnv): string | null => {
  const prober = PROBERS[kind];
  const override = env[prober.binaryEnv];

  if (override && hasDirectory(override)) {
    const path = findExecutable(override, env);

    return path !== null && existsSync(path) ? path : null;
  }

  const path = absoluteProbePath(pathOf(env));

  // An empty PATH would make findExecutable retry against the Daemon's unsanitized PATH.
  if (path === "") return null;
  const pathExt = Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATHEXT")?.[1];

  return findExecutable(override || prober.binary, { PATH: path, PATHEXT: pathExt });
};

/** `<binary> --version`, with `scratchHomeEnv` on a fresh empty directory removed afterwards. */
const versionRun = (path: string, env: ProbeEnv, scratchHomeEnv: string | null) =>
  scratchHomeEnv === null
    ? runCommand([path, "--version"], env)
    : Effect.acquireUseRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "polaris-probe-"))),
        (scratch) => runCommand([path, "--version"], { ...env, [scratchHomeEnv]: scratch }),
        (scratch) => Effect.sync(() => rmSync(scratch, { recursive: true, force: true }))
      );

/** The tested version, when `version` is older than it (but still at or above the minimum). */
export const olderThanTested = (entry: HarnessEntry, version: string | null): string | null =>
  version !== null && compareVersions(version, entry.testedVersion) < 0
    ? entry.testedVersion
    : null;

const availability = (
  entry: HarnessEntry<KnownHarnessKind>,
  fields: Pick<HarnessAvailability, "status" | "version" | "detail" | "signInArgv"> & {
    readonly signInKind?: string | null;
    readonly connectedProviders?: (typeof FxConnectedProviders)["Type"];
  }
) =>
  new HarnessAvailability({
    harness: entry.kind,
    minVersion: entry.minVersion,
    signInKind: null,
    connectedProviders: null,
    olderThanTested: fields.status === "outdated" ? null : olderThanTested(entry, fields.version),
    permissionModes: keptModes(driverCapabilities(entry.kind)),
    ...fields,
  });

export interface StagedProbe {
  readonly report: HarnessAvailability;
  readonly finish?: Effect.Effect<HarnessAvailability>;
}

/** Probe version and sign-in; networked usage checks may finish later. */
export const stageHarnessProbe = Effect.fn("harness.availability.probe")(function* (
  entry: HarnessEntry<KnownHarnessKind>,
  env: ProbeEnv,
  platform: NodeJS.Platform = process.platform
): Effect.fn.Return<StagedProbe> {
  const prober = PROBERS[entry.kind];

  // Muse ships only macOS and Linux builds, so nothing on PATH is run (ENG-1422).
  if (entry.kind === "muse" && platform === "win32")
    return {
      report: availability(entry, {
        status: "not-installed",
        version: null,
        detail: "Muse Code isn't supported on Windows Hosts.",
        signInArgv: null,
      }),
    };

  const path = harnessBinary(entry.kind, env);

  if (path === null)
    return {
      report: availability(entry, {
        status: "not-installed",
        version: null,
        detail: `${prober.binary} was not found on PATH`,
        signInArgv: null,
      }),
    };
  const probeEnv = { ...baseProbeEnv(env), ...prober.probeEnv(env) };
  const signInArgv = [path, ...entry.setup.signInCommand.slice(1)];
  const run = yield* versionRun(path, probeEnv, prober.scratchHomeEnv ?? null);

  const detected = readVersion(run, entry);

  if (detected === null) {
    const detail = failureDetail(
      `${prober.binary} --version`,
      run,
      "did not report a recognized version"
    );

    // Arbitrary CLI text can contain credentials or identities no pattern would recognize.
    if (run.stderr !== "") yield* Effect.logDebug(detail, { stderr: "[redacted]" });

    return {
      report: availability(entry, { status: "unknown", version: null, detail, signInArgv }),
    };
  }

  const { version, belowMinimum } = detected;

  if (belowMinimum)
    return {
      report: availability(entry, {
        status: "outdated",
        version,
        detail: `${entry.name} ${version} is older than ${entry.minVersion}`,
        signInArgv,
      }),
    };

  const finish = Effect.map(prober.signIn(path, probeEnv), ({ kind, ...state }) =>
    availability(entry, { ...state, signInKind: kind ?? null, version, signInArgv })
  );

  if (entry.kind === "muse" || (entry.kind === "antigravity" && antigravityHasRun(probeEnv)))
    return {
      report: availability(entry, { status: "unknown", version, detail: null, signInArgv }),
      finish,
    };

  return { report: yield* finish };
});

/** Wait for this Harness's complete answer, including any staged sign-in check. */
export const probeHarness = (
  entry: HarnessEntry<KnownHarnessKind>,
  env: ProbeEnv,
  platform?: NodeJS.Platform
) =>
  Effect.flatMap(
    stageHarnessProbe(entry, env, platform),
    ({ report, finish }) => finish ?? Effect.succeed(report)
  );
