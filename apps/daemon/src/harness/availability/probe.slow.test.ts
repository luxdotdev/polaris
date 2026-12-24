import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { HARNESS_CATALOGUE, HarnessAvailability, type KnownHarnessKind } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import {
  claudeSignInKind,
  codexSignInKind,
  harnessBinary,
  parseVersion,
  type ProbeEnv,
  probeHarness,
} from "./probe.ts";
import { hostProgram } from "../../git/planted.testing.ts";
import { bunFake, shellFake } from "../testing/shellFake.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

interface FakeHost {
  readonly env: ProbeEnv;
  readonly home: string;
  readonly bin: string;
  /** The path a fake binary named `name` runs by (`name.cmd` on Windows). */
  readonly exe: (name: string) => string;
  /** Every invocation of a fake binary, one argv per line. */
  readonly calls: () => ReadonlyArray<string>;
}

const fakeHost = (): FakeHost => {
  const root = newTempDir("polaris-availability-");
  dirs.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const log = join(root, "calls.log");
  writeFileSync(log, "");

  return {
    env: { HOME: home, PATH: bin, TMP: tmpdir(), TEMP: tmpdir() },
    home,
    bin,
    exe: (name) => join(bin, process.platform === "win32" ? `${name}.cmd` : name),
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
};

/** A fake binary: logs its argv, then answers `--version` and the status command. */
const fakeBinary = (
  host: FakeHost,
  name: string,
  script: { version: string; status: string }
): void => {
  shellFake(
    host.bin,
    name,
    `echo "$*" >> "../calls.log"
if [ "$1" = "--version" ]; then
${script.version}
fi
${script.status}`
  );
};

const entry = (kind: KnownHarnessKind) => {
  const found = HARNESS_CATALOGUE.find((harness) => harness.kind === kind);

  if (found === undefined) throw new Error(`no ${kind} in the catalogue`);

  return found;
};

/** As on Linux unless said: only Muse's report depends on the platform. */
const probe = (kind: KnownHarnessKind, env: ProbeEnv, platform: NodeJS.Platform = "linux") =>
  Effect.runPromise(probeHarness(entry(kind), env, platform));

const claudeStatus = (loggedIn: boolean) =>
  `echo '{"loggedIn": ${loggedIn}, "authMethod": "claude.ai", "email": "someone@example.com"}'; exit ${loggedIn ? 0 : 1}`;

describe("probeHarness", () => {
  test.each([
    ["ready", 'console.log("Tier: Muse Code Everyday Usage\\nWindow: 2% used\\nWeekly: 1% used");'],
    [
      "needs-sign-in",
      'console.error("muse usage: not logged in: run `muse login` first"); process.exitCode = 1;',
    ],
    ["unknown", 'console.error("private status diagnostic"); process.exitCode = 1;'],
  ] as const)("Muse readiness from its own usage command: %s", async (status, usage) => {
    const host = fakeHost();
    const binary = host.exe("custom-muse");
    const env = { ...host.env, POLARIS_MUSE: binary };
    bunFake(
      host.bin,
      "custom-muse",
      `
      if (process.env.MUSE_NO_AUTO_UPDATE !== "1" || process.env.MUSE_LOGIN !== "0") process.exit(2);
      if (process.argv[2] === "--version") console.log("Muse Code 1.4.28 (1.4.28-R10562.1)");
      else if (process.argv[2] === "usage") { ${usage} }
      else process.exit(2);
    `
    );

    const report = await probe("muse", env);
    expect(report).toMatchObject({
      status,
      version: "1.4.28",
      signInArgv: [binary, "login"],
      permissionModes: ["auto", "full-access"],
    });
    expect(JSON.stringify(report)).not.toContain("private status diagnostic");
  });

  test("on a Windows Host Muse is reported unsupported and never run", async () => {
    const host = fakeHost();
    fakeBinary(host, "muse", { version: 'echo "Muse Code 1.4.28"; exit 0', status: "exit 0" });

    const report = await probe("muse", host.env, "win32");

    expect(report).toMatchObject({
      status: "unsupported",
      detail: "Muse Code isn't supported on Windows hosts.",
      signInArgv: null,
    });
    expect(host.calls()).toEqual([]);
  });

  test("fx installed at POLARIS_FX uses FX_HOME and advertises the supported modes", async () => {
    const host = fakeHost();
    const fxHome = join(host.home, "custom-fx");
    const binary = host.exe("custom-fx");
    const env = { ...host.env, FX_HOME: fxHome, POLARIS_FX: binary };
    fakeBinary(host, "custom-fx", {
      version: "echo 0.0.18; exit 0",
      status: `echo "$FX_HOME" >> "../calls.log"
echo '{"auth":"Codex subscription","connected_providers":["codex","gateway"],"account":"someone@example.com"}'`,
    });

    const report = await probe("fx", env);

    expect(report).toMatchObject({
      status: "ready",
      version: "0.0.18",
      signInArgv: [binary, "login"],
      permissionModes: ["supervised", "auto", "full-access"],
      connectedProviders: ["codex", "gateway"],
      signInKind: null,
    });
    expect(JSON.stringify(report)).not.toContain("someone@example.com");
    expect(JSON.stringify(report)).not.toContain("Codex subscription");
    expect(host.calls()).toEqual(["--version", "status --json", fxHome]);
  });

  test.each([
    ["fx", "fx", "0.0.18", { connected_providers: ["codex"] }],
    ["antigravity", "agy", "1.5.25", { status: "SUCCESS" }],
  ] as const)(
    "%s probes receive only the environment they need",
    async (kind, binary, version, status) => {
      const host = fakeHost();
      mkdirSync(join(host.home, ".gemini", "antigravity-cli"), { recursive: true });

      const config = {
        FX_HOME: join(host.home, "fx-config"),
        XDG_CONFIG_HOME: join(host.home, "xdg-config"),
        LC_ALL: "C",
      };

      const canaries = {
        POLARIS_SECRET: "probe-canary",
        AWS_ACCESS_KEY_ID: "probe-canary",
        FX_ACCESS_TOKEN: "probe-canary",
        XDG_API_KEY: "probe-canary",
        LC_TOKEN: "probe-canary",
        SSH_AUTH_SOCK: "probe-canary",
        HTTPS_PROXY: "probe-canary",
        NODE_OPTIONS: "probe-canary",
        CODEX_HOME: "probe-canary",
      };

      const keys = Object.keys({ HOME: "", ...config, ...canaries });
      bunFake(
        host.bin,
        binary,
        `
      const version = process.argv[2] === "--version";
      const vars = ${JSON.stringify(keys)}.map((key) => [key, process.env[key]]);
      await Bun.write(version ? "../version-env" : "../status-env", JSON.stringify(Object.fromEntries(vars)));
      console.log(version ? ${JSON.stringify(version)} : ${JSON.stringify(JSON.stringify(status))});
    `
      );

      expect((await probe(kind, { ...host.env, ...config, ...canaries })).status).toBe("ready");

      const expected = {
        HOME: host.home,
        XDG_CONFIG_HOME: config.XDG_CONFIG_HOME,
        LC_ALL: config.LC_ALL,
        FX_HOME: kind === "fx" ? config.FX_HOME : undefined,
      };

      for (const phase of ["version", "status"]) {
        expect(JSON.parse(readFileSync(join(host.home, "..", `${phase}-env`), "utf8"))).toEqual(
          expected
        );
      }
    }
  );

  test.each([
    ['echo \'{"auth":"missing"}\'', "needs-sign-in"],
    ["echo '{\"connected_providers\":[]}'", "needs-sign-in"],
    ['echo \'{"auth":"missing","connected_providers":"codex"}\'', "unknown"],
    ['echo \'{"connected_providers":[""]}\'', "unknown"],
    ['echo \'{"auth":"Codex subscription"}\'', "unknown"],
    ['echo \'{"connected_providers":["codex"]}\'; exit 1', "unknown"],
    ['echo \'{"connected_providers":["codex"]}\'; printf "%070000d" 0 >&2', "unknown"],
    ['printf "{\\"connected_providers\\":[\\"codex\\"]}"; printf "%70000s" " "', "unknown"],
  ] as const)("fx status with %s is %s", async (status, expected) => {
    const host = fakeHost();
    fakeBinary(host, "fx", { version: "echo 0.0.18; exit 0", status });

    expect((await probe("fx", host.env)).status).toBe(expected);
  });

  test.each([
    ["unlisted backend", ["codex", "preview-backend"]],
    ["account address", ["codex", "someone@example.com"]],
    ["account label", ["someone example"]],
    ["newline", ["codex\n"]],
    ["overlong id", ["a".repeat(65)]],
    ["too many ids", Array.from({ length: 17 }, () => "codex")],
  ] as const)("fx drops an invalid provider list with %s", async (_label, providers) => {
    const host = fakeHost();
    fakeBinary(host, "fx", {
      version: "echo 0.0.18; exit 0",
      status: `printf '%s' '${JSON.stringify({ connected_providers: providers })}'`,
    });

    expect(await probe("fx", host.env)).toMatchObject({
      status: "unknown",
      connectedProviders: null,
    });
  });

  test.each([
    ["fx", "fx", "0.0.19-preview.2"],
    ["antigravity", "agy", `1.5.26+${"build".repeat(40)}`],
  ] as const)("%s publishes only a release version", async (kind, binary, version) => {
    const host = fakeHost();
    bunFake(host.bin, binary, `console.log(${JSON.stringify(version)});`);

    const report = await probe(kind, host.env);

    expect(report.version).toBeNull();
    expect(JSON.stringify(Schema.encodeSync(HarnessAvailability)(report))).not.toContain(version);
  });

  test.each([
    ["claude", "2.1.284 (Claude Code)\n", "2.1.284"],
    ["codex", "codex-cli 0.158.0\n", "0.158.0"],
    ["codex", "codex-cli 0.159.0-alpha.2", "0.159.0-alpha.2"],
    ["opencode", "opencode v2.4.3", "2.4.3"],
    ["copilot", "GitHub Copilot CLI 1.0.89.\nRun 'copilot update'", "1.0.89"],
    ["cursor", "2026.12.01-2cce722", "2026.12.01"],
  ] as const)("parses %s version output %j", (kind, output, expected) => {
    expect(parseVersion(output, kind)).toBe(expected);
  });

  test.each([
    ["claude", "2.1.284-sk-test-canary (Claude Code)"],
    ["codex", "codex-cli 0.158.0+token-canary"],
    ["codex", "codex-cli 0.158.0-alpha.123456"],
    ["opencode", "opencode v2.4.3-preview.token-canary"],
    ["copilot", "GitHub Copilot CLI 1.0.89-ghp_test_canary."],
    ["cursor", "2026.12.01-2cce722-token-canary"],
    ["cursor", "2026.12.01-0123456789abcdef"],
    ["claude", "12345.1.1"],
    ["opencode", "dev build 2.4.3"],
  ] as const)("rejects unrecognized %s version text", (kind, output) => {
    expect(parseVersion(output, kind)).toBeNull();
  });

  test("a Harness missing from PATH is not installed, with no sign-in", async () => {
    const host = fakeHost();

    for (const kind of ["claude", "codex", "opencode"] as const) {
      expect(await probe(kind, host.env)).toMatchObject({
        harness: kind,
        status: "not-installed",
        version: null,
        signInArgv: null,
      });
    }
  });

  test("each report lists the permission modes its driver keeps: Cursor CLI's lacks supervised (ENG-1052)", async () => {
    const host = fakeHost();

    expect((await probe("cursor", host.env)).permissionModes).toEqual([
      "plan",
      "auto-edits",
      "auto",
      "full-access",
    ]);
    expect((await probe("claude", host.env)).permissionModes).toContain("supervised");
  });

  test("Claude signed in is ready; its account details never leave the probe", async () => {
    const host = fakeHost();
    writeFileSync(join(host.home, ".claude.json"), "{}");
    fakeBinary(host, "claude", {
      version: "echo '2.1.290 (Claude Code)'; exit 0",
      status: claudeStatus(true),
    });

    const result = await probe("claude", host.env);

    expect(result).toMatchObject({
      status: "ready",
      version: "2.1.290",
      minVersion: entry("claude").minVersion,
      detail: null,
      signInArgv: [host.exe("claude"), "auth", "login"],
    });
    expect(JSON.stringify(result)).not.toContain("example.com");
    expect(host.calls()).toEqual(["--version", "auth status --json"]);
  });

  test("Claude not signed in needs sign-in, with the argv of its own sign-in", async () => {
    const host = fakeHost();
    writeFileSync(join(host.home, ".claude.json"), "{}");
    fakeBinary(host, "claude", { version: "echo 2.1.283; exit 0", status: claudeStatus(false) });

    expect(await probe("claude", host.env)).toMatchObject({
      status: "needs-sign-in",
      signInArgv: [host.exe("claude"), "auth", "login"],
    });
  });

  test("Claude never run on the Host needs sign-in without running its status command", async () => {
    const host = fakeHost();
    fakeBinary(host, "claude", { version: "echo 2.1.283; exit 0", status: claudeStatus(true) });

    expect(await probe("claude", host.env)).toMatchObject({ status: "needs-sign-in" });
    expect(host.calls()).toEqual(["--version"]);
    expect(readdirSync(host.home)).toEqual([]);
  });

  test("Claude's config directory follows CLAUDE_CONFIG_DIR", async () => {
    const host = fakeHost();
    const configDir = join(host.home, "cc");
    mkdirSync(configDir);
    writeFileSync(join(configDir, ".claude.json"), "{}");
    fakeBinary(host, "claude", { version: "echo 2.1.283; exit 0", status: claudeStatus(true) });

    expect(await probe("claude", { ...host.env, CLAUDE_CONFIG_DIR: configDir })).toMatchObject({
      status: "ready",
    });
  });

  test("a failed Claude status probe reports the exit code, not the Harness output", async () => {
    const host = fakeHost();
    writeFileSync(join(host.home, ".claude.json"), "{}");
    fakeBinary(host, "claude", {
      version: "echo 2.1.283; exit 0",
      status: "echo 'error: unknown command auth' >&2; exit 2",
    });

    expect(await probe("claude", host.env)).toMatchObject({
      status: "unknown",
      detail: "`claude auth status` exited with code 2",
    });
  });

  test("between the minimum and the tested version it's usable, with a quiet note", async () => {
    // The versions real Hosts ran (B4c): Claude Code 2.1.272 and 2.1.282, Codex 0.154.0.
    for (const version of ["2.1.272", "2.1.282"]) {
      const host = fakeHost();
      writeFileSync(join(host.home, ".claude.json"), "{}");
      fakeBinary(host, "claude", {
        version: `echo '${version} (Claude Code)'; exit 0`,
        status: claudeStatus(true),
      });

      expect(await probe("claude", host.env)).toMatchObject({
        status: "ready",
        version,
        olderThanTested: entry("claude").testedVersion,
      });
    }

    const host = fakeHost();
    mkdirSync(join(host.home, ".codex"));
    fakeBinary(host, "codex", { version: "echo 'codex-cli 0.154.0'; exit 0", status: "exit 0" });

    expect(await probe("codex", host.env)).toMatchObject({
      status: "ready",
      version: "0.154.0",
      olderThanTested: entry("codex").testedVersion,
    });
  }, 60_000);

  test("the tested version or newer carries no note; a note survives needs-sign-in", async () => {
    const host = fakeHost();
    writeFileSync(join(host.home, ".claude.json"), "{}");
    const tested = entry("claude").testedVersion;
    fakeBinary(host, "claude", { version: `echo ${tested}; exit 0`, status: claudeStatus(true) });

    expect(await probe("claude", host.env)).toMatchObject({ olderThanTested: null });

    const old = fakeHost();
    writeFileSync(join(old.home, ".claude.json"), "{}");
    fakeBinary(old, "claude", { version: "echo 2.1.272; exit 0", status: claudeStatus(false) });

    expect(await probe("claude", old.env)).toMatchObject({
      status: "needs-sign-in",
      olderThanTested: tested,
    });
  });

  test.each([
    ["codex", "echo 'codex-cli 0.100.0'; exit 0", "exit 0", "0.100.0"],
    ["opencode", "echo 1.15.5; exit 0", "exit 0", "1.15.5"],
  ] as const)(
    "%s below its minimum is outdated, and sign-in isn't checked",
    async (kind, version, status, parsed) => {
      const host = fakeHost();
      mkdirSync(join(host.home, `.${kind}`));
      fakeBinary(host, kind, { version, status });

      expect(await probe(kind, host.env)).toMatchObject({
        status: "outdated",
        version: parsed,
        minVersion: entry(kind).minVersion,
        olderThanTested: null,
      });
      expect(host.calls()).toEqual(["--version"]);
    }
  );

  test("Codex: exit 0 is ready, 'Not logged in' needs sign-in, anything else is unknown", async () => {
    const cases = [
      { status: "echo 'Logged in using an API key - sk-***'; exit 0", expected: "ready" },
      { status: "echo 'Not logged in' >&2; exit 1", expected: "needs-sign-in" },
      { status: "echo 'Error loading configuration' >&2; exit 1", expected: "unknown" },
    ] as const;

    for (const { status, expected } of cases) {
      const host = fakeHost();
      mkdirSync(join(host.home, ".codex"));
      fakeBinary(host, "codex", { version: "echo 'codex-cli 0.158.0'; exit 0", status });

      const result = await probe("codex", host.env);

      expect(result.status).toBe(expected);
      expect(result.signInArgv).toEqual([host.exe("codex"), "login"]);
      expect(JSON.stringify(result)).not.toContain("sk-");
    }
  });

  test("Codex gets CODEX_HOME explicitly, and isn't asked when it has never run", async () => {
    const host = fakeHost();
    fakeBinary(host, "codex", {
      version: `echo "home=$CODEX_HOME" >> "../calls.log"; echo 'codex-cli 0.158.0'; exit 0`,
      status: "exit 0",
    });

    expect(await probe("codex", host.env)).toMatchObject({ status: "needs-sign-in" });
    expect(host.calls()).toEqual(["--version", `home=${join(host.home, ".codex")}`]);
    expect(readdirSync(host.home)).toEqual([]);
  });

  test("POLARIS_CODEX overrides PATH; a missing override is not installed", async () => {
    const host = fakeHost();
    mkdirSync(join(host.home, ".codex"));
    fakeBinary(host, "codex", { version: "echo 'codex-cli 0.158.0'; exit 0", status: "exit 0" });

    const env = { ...host.env, PATH: "", POLARIS_CODEX: host.exe("codex") };
    expect(await probe("codex", env)).toMatchObject({ status: "ready" });
    expect(await probe("codex", { ...env, POLARIS_CODEX: join(host.bin, "nope") })).toMatchObject({
      status: "not-installed",
    });
  });

  test("OpenCode is ready once installed; --version writes nothing under the user's home", async () => {
    const host = fakeHost();
    fakeBinary(host, "opencode", {
      version: `mkdir -p "$XDG_DATA_HOME/opencode"; echo "opencode v2.4.3"; exit 0`,
      status: "exit 0",
    });

    expect(await probe("opencode", host.env)).toMatchObject({
      status: "ready",
      version: "2.4.3",
      minVersion: entry("opencode").minVersion,
      signInArgv: [host.exe("opencode"), "auth", "login"],
    });
    expect(readdirSync(host.home)).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "OpenCode's --version gets a new private scratch directory each run, removed after (V-27)",
    async () => {
      const host = fakeHost();
      fakeBinary(host, "opencode", {
        version: `/bin/ls -ld "\${XDG_DATA_HOME%/data}" >> "../calls.log"; /bin/mkdir -p "$XDG_DATA_HOME"; echo "$XDG_DATA_HOME" >> "../calls.log"; echo "opencode v2.4.3"; exit 0`,
        status: "exit 0",
      });

      await probe("opencode", host.env);
      await probe("opencode", host.env);

      const [, mode, first = "", , , second = ""] = host.calls();
      expect(mode).toStartWith("drwx------");
      expect(first).not.toBe(second);

      for (const data of [first, second]) {
        expect(dirname(dirname(data))).toBe(tmpdir());
        expect(existsSync(dirname(data))).toBe(false);
      }
    }
  );

  test("an OpenCode 1 is outdated: the driver speaks OpenCode 2's API only", async () => {
    const host = fakeHost();
    fakeBinary(host, "opencode", { version: "echo 1.18.33; exit 0", status: "exit 0" });

    expect(await probe("opencode", host.env)).toMatchObject({
      status: "outdated",
      version: "1.18.33",
      detail: "OpenCode 1.18.33 is older than 2.4.3",
    });
  });

  test("an ACP Harness never run on the Host needs sign-in; otherwise it can't say", async () => {
    const host = fakeHost();
    fakeBinary(host, "copilot", {
      version: "echo 'GitHub Copilot CLI 1.0.89.'; exit 0",
      status: "",
    });

    expect(await probe("copilot", host.env)).toMatchObject({
      status: "needs-sign-in",
      version: "1.0.89",
      signInArgv: [host.exe("copilot"), "login"],
    });

    mkdirSync(join(host.home, ".copilot"));
    expect(await probe("copilot", host.env)).toMatchObject({
      status: "unknown",
      detail: "GitHub Copilot CLI reports its sign-in when a session starts",
    });
    // Only `--version` ran: an ACP Harness has no status command to ask.
    expect(host.calls()).toEqual(["--version", "--version"]);
  });

  test("Antigravity CLI: agy below 1.5.21 is outdated; its app data under ~/.gemini says it has run", async () => {
    const host = fakeHost();
    fakeBinary(host, "agy", { version: "echo 1.5.20; exit 0", status: "" });

    expect(await probe("antigravity", host.env)).toMatchObject({
      status: "outdated",
      version: "1.5.20",
      minVersion: "1.5.21",
    });

    fakeBinary(host, "agy", { version: "echo 1.5.21; exit 0", status: "" });
    expect(await probe("antigravity", host.env)).toMatchObject({
      status: "needs-sign-in",
      version: "1.5.21",
      signInArgv: [host.exe("agy")],
    });
    // Nothing was written to the home: `--version` runs without a scratch home.
    expect(readdirSync(host.home)).toEqual([]);

    // Gemini CLI's own `~/.gemini` alone isn't Antigravity CLI having run.
    mkdirSync(join(host.home, ".gemini"));
    expect((await probe("antigravity", host.env)).status).toBe("needs-sign-in");

    mkdirSync(join(host.home, ".gemini", "antigravity-cli"));
    expect((await probe("antigravity", host.env)).status).toBe("unknown");
    expect(host.calls()).toEqual([
      "--version",
      "--version",
      "--version",
      "--version",
      "usage --json",
    ]);
  }, 60_000);

  test.each([
    ['echo \'{"status":"SUCCESS","account":"someone@example.com"}\'', "ready"],
    [
      "echo 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.' >&2; exit 1",
      "needs-sign-in",
    ],
    ["echo 'request failed for someone@example.com' >&2; exit 1", "unknown"],
    ['echo \'{"status":"ERROR"}\'', "unknown"],
    ['echo \'{"status":["SUCCESS"]}\'', "unknown"],
    ['echo \'{"status":"SUCCESS"}\'; exit 1', "unknown"],
  ] as const)("Antigravity CLI usage with %s is %s", async (status, expected) => {
    const host = fakeHost();
    mkdirSync(join(host.home, ".gemini", "antigravity-cli"), { recursive: true });
    fakeBinary(host, "agy", { version: "echo 1.5.25; exit 0", status });

    const report = await probe("antigravity", host.env);

    expect(report.status).toBe(expected);
    expect(JSON.stringify(report)).not.toContain("someone@example.com");
  });

  // What `cursor-agent --version` and `status` print (2026.12.01, captured).
  const cursorBinary = (host: FakeHost, version: string, status: string) =>
    fakeBinary(host, "cursor-agent", {
      version: `/bin/mkdir -p "\${CURSOR_CONFIG_DIR:-$HOME/.cursor}"; echo '${version}'; exit 0`,
      status: `if [ "$1" = "status" ]; then echo '${status}'; exit 0; fi`,
    });

  test("Cursor CLI's dated version with a build hash is the tested one, not a prerelease of it", async () => {
    const host = fakeHost();
    mkdirSync(join(host.home, ".cursor"));
    cursorBinary(host, "2026.12.01-2cce722", "✓ Logged in as someone@example.com\nTeam: Acme");

    const report = await probe("cursor", host.env);

    expect(report).toMatchObject({
      status: "ready",
      version: "2026.12.01",
      detail: null,
      olderThanTested: null,
      signInArgv: [host.exe("cursor-agent"), "login"],
    });
    expect(JSON.stringify(report)).not.toContain("someone@example.com");
    expect(host.calls()).toEqual(["--version", "status"]);
  });

  test("an older dated Cursor CLI is outdated; a newer one is usable without a note", async () => {
    const old = fakeHost();
    cursorBinary(old, "2026.11.30-0a1b2c3", "");

    expect(await probe("cursor", old.env)).toMatchObject({
      status: "outdated",
      version: "2026.11.30",
    });

    const newer = fakeHost();
    mkdirSync(join(newer.home, ".cursor"));
    cursorBinary(newer, "2027.1.5-ffffff0", "✓ Logged in as someone@example.com");

    expect(await probe("cursor", newer.env)).toMatchObject({
      status: "ready",
      olderThanTested: null,
    });
  });

  test("Cursor CLI: 'Not logged in' needs sign-in; never run, status isn't asked and --version writes into a scratch dir", async () => {
    const host = fakeHost();
    cursorBinary(host, "2026.12.01-2cce722", "Not logged in");

    expect(await probe("cursor", host.env)).toMatchObject({
      status: "needs-sign-in",
      detail: "Cursor CLI hasn't been run on this host yet",
    });
    expect(readdirSync(host.home)).toEqual([]);
    expect(host.calls()).toEqual(["--version"]);

    mkdirSync(join(host.home, ".cursor"));
    expect(await probe("cursor", host.env)).toMatchObject({
      status: "needs-sign-in",
      detail: "not signed in",
    });
  });

  test.each([
    ["fx", "fx"],
    ["antigravity", "agy"],
  ] as const)("%s sends a classified version failure instead of stderr", async (kind, binary) => {
    const host = fakeHost();
    fakeBinary(host, binary, {
      version: "echo 'stderr-canary account@example.com' >&2; exit 27",
      status: "exit 0",
    });

    const report = Schema.encodeSync(HarnessAvailability)(await probe(kind, host.env));
    expect(report).toMatchObject({
      status: "unknown",
      version: null,
      detail: `\`${binary} --version\` exited with code 27`,
    });
    expect(JSON.stringify(report)).not.toContain("stderr-canary");
    expect(host.calls()).toEqual(["--version"]);
  });

  test.each(["development", "99999999999999999999999999999.1.2"])(
    "an unrecognized version (%s) does not trigger a sign-in probe",
    async (version) => {
      const host = fakeHost();
      fakeBinary(host, "fx", { version: `echo ${version}; exit 0`, status: "exit 0" });

      expect(await probe("fx", host.env)).toMatchObject({
        status: "unknown",
        version: null,
        detail: "`fx --version` did not report a recognized version",
      });
      expect(host.calls()).toEqual(["--version"]);
    }
  );
});

test("probing loads no driver, so the Agent SDK, Codex bindings, OpenCode and ACP drivers stay unloaded (ENG-196)", async () => {
  const script = `
    const { Effect } = await import("effect");
    const { Availability } = await import("./availability/index.ts");
    await Effect.runPromise(
      Effect.flatMap(Availability, (a) => a.get(true)).pipe(
        Effect.provide(Availability.layer({ env: { PATH: "" } }))
      )
    );
    const loaded = Object.keys(require.cache).filter((k) =>
      /claude-agent-sdk|harness\\/(claude|codex)\\/|harness\\/opencode\\/(?!version\\.ts)|harness\\/acp\\/(?!harnesses\\.ts)/.test(k)
    );
    console.log(JSON.stringify(loaded));
  `;

  const proc = Bun.spawn([process.execPath, "-e", script], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "inherit",
  });

  expect(JSON.parse(await new Response(proc.stdout).text())).toEqual([]);
  expect(await proc.exited).toBe(0);
}, 60_000);

describe("sign-in kind", () => {
  test("Claude Code: the plan, an API key, or a cloud provider; never an identity", () => {
    expect(
      claudeSignInKind({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })
    ).toBe("Claude Max");
    expect(claudeSignInKind({ loggedIn: true, authMethod: "api_key" })).toBe("API key");
    expect(claudeSignInKind({ loggedIn: true, apiProvider: "bedrock" })).toBe("Amazon Bedrock");
    expect(claudeSignInKind({ loggedIn: true, authMethod: "claude.ai" })).toBeNull();
  });

  test.each([
    ["claude", { loggedIn: true, subscriptionType: "sample@example.test" }],
    ["claude", { loggedIn: true, apiProvider: "synthetic-provider-token" }],
    ["codex", "Logged in using Demo Team"],
  ] as const)(
    "%s reports readiness without an unclassified sign-in label",
    async (kind, output) => {
      const host = fakeHost();
      writeFileSync(join(host.home, ".claude.json"), "{}");
      mkdirSync(join(host.home, ".codex"));
      bunFake(
        host.bin,
        kind,
        `console.log(process.argv[2] === "--version" ? ${JSON.stringify(entry(kind).testedVersion)} : ${JSON.stringify(kind === "claude" ? JSON.stringify(output) : output)});`
      );

      expect(await probe(kind, host.env)).toMatchObject({ status: "ready", signInKind: null });
    }
  );

  test("Codex: how `codex login status` says it's signed in, never the key", () => {
    expect(codexSignInKind("Logged in using ChatGPT\n")).toBe("ChatGPT");
    expect(codexSignInKind("Logged in using an API key - sk-proj-***abcd\n")).toBe("API key");
    expect(codexSignInKind("")).toBeNull();
  });
});

test.each([
  ["fx", "fx", "POLARIS_FX"],
  ["antigravity", "agy", "POLARIS_ANTIGRAVITY"],
] as const)(
  "%s resolves only absolute PATH entries, unless explicitly overridden with a file path",
  (kind, binary, override) => {
    const host = fakeHost();
    const version = entry(kind).testedVersion;
    const cwdProgram = hostProgram(host.home, binary, version);
    hostProgram(join(host.home, "relative"), binary, version);
    const absoluteProgram = hostProgram(host.bin, binary, version);
    const cwd = process.cwd();
    process.chdir(host.home);

    try {
      const relative = ["", ".", "relative", ""].join(delimiter);
      const pathKey = process.platform === "win32" ? "Path" : "PATH";

      expect(harnessBinary(kind, { [pathKey]: relative })).toBeNull();
      expect(harnessBinary(kind, { [pathKey]: `${relative}${delimiter}${host.bin}` })).toBe(
        absoluteProgram
      );
      expect(
        harnessBinary(kind, { [pathKey]: relative, [override]: `./${basename(cwdProgram)}` })
      ).toBe(join(process.cwd(), basename(cwdProgram)));
    } finally {
      process.chdir(cwd);
    }
  }
);
