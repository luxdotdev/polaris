import { OSC_BEL, OSC_PREFIX } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Option, Predicate, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { makeFakeBlobChannel } from "../files/testing.ts";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { hostSettings } from "../settings/index.ts";
import { EventStore } from "../store/EventStore.ts";
import { TerminalRpcs, TerminalRpcsLive } from "./TerminalRpcs.ts";
import { makeTerminalsWith, TerminalItem, Terminals } from "./Terminals.ts";

const zsh = Bun.which("zsh");

const bash = Bun.which("bash");

const fish = Bun.which("fish");

const withShell = async (
  program: string,
  run: (terminals: Terminals["Service"], root: string) => Effect.Effect<void, unknown, never>
) => {
  const root = newTempDir("polaris shell '");
  const home = join(root, "home");
  const rc = join(root, "custom zsh");
  const nextRc = join(rc, "next");

  const oldEnv = {
    HOME: process.env.HOME,
    POLARIS_SHELL_INTEGRATION_NONCE: process.env.POLARIS_SHELL_INTEGRATION_NONCE,
    ZDOTDIR: process.env.ZDOTDIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    fish_features: process.env.fish_features,
    BASH_SILENCE_DEPRECATION_WARNING: process.env.BASH_SILENCE_DEPRECATION_WARNING,
    LC_ALL: process.env.LC_ALL,
  };

  try {
    mkdirSync(home);
    mkdirSync(nextRc, { recursive: true });
    Object.assign(process.env, {
      HOME: home,
      POLARIS_SHELL_INTEGRATION_NONCE: "inherited-fixture",
      ZDOTDIR: rc,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      fish_features: "no-query-term",
      BASH_SILENCE_DEPRECATION_WARNING: "1",
      LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
    });
    writeFileSync(join(rc, ".zshenv"), 'FROM_RC=env; ZDOTDIR="$ZDOTDIR/next"; RCS_DIR=$ZDOTDIR\n');
    writeFileSync(join(nextRc, ".zprofile"), "FROM_RC=$FROM_RC-profile\n");
    writeFileSync(
      join(nextRc, ".zshrc"),
      'FROM_RC=$FROM_RC-rc; bindkey -e; precmd() { printf "[user-hook]"; }; fixture_theme() { PROMPT="zsh-fixture> "; }; precmd_functions+=(fixture_theme); false\n'
    );
    writeFileSync(join(nextRc, ".zlogin"), "FROM_RC=$FROM_RC-login\n");
    writeFileSync(join(home, ".bash_profile"), 'FROM_RC=profile; source "$HOME/.bashrc"\n');
    writeFileSync(join(home, ".bash_login"), "FROM_RC=wrong-profile\n");
    writeFileSync(
      join(home, ".bashrc"),
      'FROM_RC=$FROM_RC-rc; PROMPT_COMMAND=fixture_prompt; fixture_prompt() { printf "[pc]"; PS1="bash-fixture> "; }; HISTFILE=/dev/null; false\n'
    );
    mkdirSync(join(home, "fish"));
    writeFileSync(
      join(home, "fish/config.fish"),
      'set -g FROM_RC fish-config; function fish_prompt; printf "fish-fixture> "; end; false\n'
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const terminals = yield* makeTerminalsWith({
          stateDir: root,
          shellArgv: () => [program, "-l"],
        });

        yield* run(terminals, root);
      }).pipe(Effect.scoped)
    );
  } finally {
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

    await removeTempDirSettled(root);
  }
};

const interact = Effect.fnUntraced(function* (
  terminals: Terminals["Service"],
  cwd: string,
  argv: Array<string> | null = null
) {
  const id = yield* terminals.open({ cwd, cols: 100, rows: 24, argv });
  const decoder = new TextDecoder();
  let output = "";
  let nonce: string | undefined;
  yield* terminals.attach(id).pipe(
    Stream.runForEach((item) =>
      Effect.sync(() =>
        TerminalItem.match(item, {
          Output: ({ data, shellIntegrationNonce }) => {
            nonce ??= shellIntegrationNonce;
            output += decoder.decode(data, { stream: true });
          },
          Exit: ({ code }) => {
            output += `<exit ${code}>`;
          },
        })
      )
    ),
    Effect.forkChild
  );

  const waitFor = (text: string, from = 0) =>
    Effect.gen(function* () {
      for (let i = 0; i < 150; i++) {
        if (output.includes(text, from)) return output.slice(from);
        yield* Effect.sleep("20 millis");
      }

      const redact = (value: string) =>
        nonce === undefined ? value : value.replaceAll(nonce, "<nonce>");

      throw new Error(
        `Missing ${JSON.stringify(redact(text))} in ${JSON.stringify(redact(output.slice(from)))}`
      );
    });

  const osc = (code: number, data: string) => `\x1b]${code};${data};polaris-nonce=${nonce}\x07`;

  return {
    nonce: () => nonce,
    osc,
    mark: (value: string) => osc(133, value),
    buffer: (text: string, cursor: number) =>
      osc(6973, `buffer;${cursor};${Buffer.from(text).toString("base64")}`),
    waitForPrompt: () =>
      Effect.gen(function* () {
        yield* waitFor("\x1b]133;B;");

        return yield* waitFor(osc(133, "B"));
      }),
    send: (text: string) => terminals.input(id, new TextEncoder().encode(text)),
    waitFor,
    length: () => output.length,
  };
});

const userCwd = "file://fixture.example/user%20cwd";

const checkCwdReport = (program: string) =>
  withShell(program, (terminals, root) =>
    Effect.gen(function* () {
      const name = "dir é🙂%#?~_.-\x07\x1b\\\nend";
      mkdirSync(join(root, name));
      const fixtureReport = `printf '\\033]7;${userCwd.replaceAll("%", "%%")}\\007'`;

      if (program === zsh) {
        writeFileSync(
          join(root, "custom zsh/next/.zshrc"),
          `precmd() { ${fixtureReport}; }; PROMPT='fixture> '\n`
        );
      } else if (program === fish) {
        writeFileSync(
          join(root, "home/fish/config.fish"),
          `function fixture_cwd --on-event fish_prompt\n  ${fixtureReport}\nend\nfunction fish_prompt; printf 'fixture> '; end\n`
        );
      } else {
        writeFileSync(
          join(root, "home/.bashrc"),
          `PROMPT_COMMAND="${fixtureReport}"; PS1='fixture> '\n`
        );
      }

      const pty = yield* interact(terminals, realpathSync(root));
      const prompt = yield* pty.waitForPrompt();
      expect(prompt).toContain(`\x1b]7;${userCwd}\x07`);
      const start = pty.length();
      yield* pty.send(`cd -- "$(printf 'dir é🙂%%#?~_.-\\007\\033\\134\\012end')"\r`);
      const afterCd = yield* pty.waitFor(pty.mark("B"), start);

      const parent = encodeURI(realpathSync(root)).replace(
        /[!'()*#$&+,;:=?@]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
      );

      const expected = pty.osc(
        7,
        `file://${hostname()}${parent}/dir%20%C3%A9%F0%9F%99%82%25%23%3F~_.-%07%1B%5C%0Aend`
      );

      expect(afterCd.split(pty.mark("A"), 1)[0]).toContain(expected);
      expect(afterCd).toContain(`\x1b]7;${userCwd}\x07`);
      const next = pty.length();
      yield* pty.send("true\r");
      const sameCwd = yield* pty.waitFor(pty.mark("B"), next);
      expect(sameCwd.split(pty.mark("A"), 1)[0]).toContain(expected);
    })
  );

for (const [name, program] of [
  ["zsh", zsh],
  ["bash", bash],
  ["fish", fish],
  ["system bash", process.platform === "darwin" && bash !== "/bin/bash" ? "/bin/bash" : null],
] as const) {
  test.skipIf(process.platform === "win32" || !program)(
    `${name} reports the encoded cwd at every prompt without replacing the user's OSC 7`,
    () => checkCwdReport(program!)
  );
}

const command = `printf 'VALUE=<%s>\\n' "$FROM_RC"`;

type Pty = Effect.Success<ReturnType<typeof interact>>;

const expectCommand = (pty: Pty, output: string, value: string, done: string) => {
  const start = output.indexOf(pty.mark("C"));
  const result = output.indexOf(`VALUE=<${value}>`);
  const end = output.indexOf(pty.mark(done));
  expect(start).toBeGreaterThanOrEqual(0);
  expect(result).toBeGreaterThan(start);
  expect(end).toBeGreaterThan(result);
  expect(output.indexOf(pty.mark("A"), end)).toBeGreaterThan(end);
};

const checkEdits = (pty: Pty) =>
  Effect.gen(function* () {
    const text = "é🙂";
    yield* pty.send(text);
    yield* pty.waitFor(pty.buffer(text, 2));
    yield* pty.send("\x1b[D");
    yield* pty.waitFor(pty.buffer(text, 1));
    const offset = pty.length();
    yield* pty.send("\x1b[C\x7f\x7f");
    yield* pty.waitFor(pty.buffer("", 0), offset);
  });

test.skipIf(process.platform === "win32" || !zsh)(
  "zsh runs the four user startup files and reports Unicode edits and command boundaries",
  () =>
    withShell(zsh!, (terminals, root) =>
      Effect.gen(function* () {
        const pty = yield* interact(terminals, root);
        const prompt = yield* pty.waitForPrompt();
        expect(prompt).toContain("[user-hook]");
        expect(prompt).toContain(`${pty.mark("A")}zsh-fixture> ${pty.mark("B")}`);
        yield* checkEdits(pty);
        const offset = pty.length();
        yield* pty.send(
          `${command}; [[ $ZDOTDIR == "$RCS_DIR" && ! -v POLARIS_ZSH_ZDOTDIR ]] && (exit 7)\r`
        );
        expectCommand(
          pty,
          yield* pty.waitFor(pty.mark("B"), offset),
          "env-profile-rc-login",
          "D;7"
        );
      })
    )
);

test.skipIf(process.platform !== "darwin" || !zsh)(
  "zsh gives the macOS system rc the user's ZDOTDIR before it chooses HISTFILE",
  () =>
    withShell(zsh!, (terminals, root) =>
      Effect.gen(function* () {
        const readHistoryPath = (argv: Array<string> | null) =>
          Effect.gen(function* () {
            const pty = yield* interact(terminals, root, argv);
            yield* pty.waitFor("zsh-fixture> ");
            yield* pty.send('[[ $HISTFILE == "$RCS_DIR/.zsh_history" ]]; exit $?\r');

            return yield* pty.waitFor("<exit ");
          });

        expect(yield* readHistoryPath([zsh!, "-l"])).toContain("<exit 0>");
        expect(yield* readHistoryPath(null)).toContain("<exit 0>");
      })
    )
);

const bashMajor = (program: string) =>
  Number(
    Bun.spawnSync([program, "--version"])
      .stdout.toString()
      .match(/version (\d+)/)?.[1]
  );

const checkBash = (program: string) =>
  withShell(program, (terminals, root) =>
    Effect.gen(function* () {
      const pty = yield* interact(terminals, root);
      const prompt = yield* pty.waitForPrompt();
      expect(prompt).toContain("[pc]");
      expect(prompt).toContain(`${pty.mark("A")}bash-fixture> ${pty.mark("B")}`);
      const offset = pty.length();
      yield* pty.send(`${command}\r`);
      expectCommand(pty, yield* pty.waitFor(pty.mark("B"), offset), "profile-rc", "D");
    })
  );

test.skipIf(process.platform === "win32" || !bash)(
  "bash runs the first login profile and keeps PROMPT_COMMAND",
  () => checkBash(bash!)
);

test.skipIf(process.platform !== "darwin" || bash === "/bin/bash")(
  "system bash uses command marks without PS0",
  () => checkBash("/bin/bash")
);

const checkBashLogout = (program: string) =>
  withShell(program, (terminals, root) =>
    Effect.gen(function* () {
      writeFileSync(
        join(root, "home/.bash_profile"),
        'shopt -q login_shell && printf "[native-login]"; source "$HOME/.bashrc"\n'
      );
      writeFileSync(join(root, "home/.bash_logout"), 'printf "[user-logout]"\n');
      const pty = yield* interact(terminals, root);
      const prompt = yield* pty.waitForPrompt();
      expect(prompt).toContain("[native-login]");
      yield* pty.send("exit 7\r");
      const output = yield* pty.waitFor("<exit 7>");
      expect(output.match(/\[user-logout\]/g)).toHaveLength(1);
    })
  );

test.skipIf(process.platform === "win32" || !bash)(
  "bash runs the profile and logout in a native login shell",
  () => checkBashLogout(bash!)
);

test.skipIf(process.platform !== "darwin" || bash === "/bin/bash")(
  "system bash also runs the profile and logout in a native login shell",
  () => checkBashLogout("/bin/bash")
);

test.skipIf(process.platform === "win32" || !bash)(
  "bash loads the profile's history file, not the default file",
  () =>
    withShell(bash!, (terminals, root) =>
      Effect.gen(function* () {
        writeFileSync(join(root, "home/.bash_history"), "echo from-default-history\n");
        writeFileSync(join(root, "home/custom-history"), "echo from-custom-history\n");
        writeFileSync(
          join(root, "home/.bash_profile"),
          'source "$HOME/.bashrc"; HISTFILE="$HOME/custom-history"\n'
        );
        const pty = yield* interact(terminals, root);
        yield* pty.waitForPrompt();
        const offset = pty.length();
        yield* pty.send("history\r");
        const output = yield* pty.waitFor(pty.mark("B"), offset);
        expect(output).toContain("echo from-custom-history");
        expect(output).not.toContain("echo from-default-history");
      })
    )
);

test.skipIf(process.platform === "win32" || !bash || bashMajor(bash) < 5)(
  "bash runs both exported indexed PROMPT_COMMAND entries before marking the prompt",
  () =>
    withShell(bash!, (terminals, root) =>
      Effect.gen(function* () {
        writeFileSync(
          join(root, "home/.bashrc"),
          'PROMPT_COMMAND=(\'printf "[first]"\' \'printf "[second]"; PS1="bash-array> "\'); export PROMPT_COMMAND\n'
        );
        const pty = yield* interact(terminals, root);
        const prompt = yield* pty.waitFor("bash-array> ");
        expect(prompt).toContain("[first][second]");
        expect(yield* pty.waitForPrompt()).toContain(
          `${pty.mark("A")}bash-array> ${pty.mark("B")}`
        );
      })
    )
);

const checkSilentRead = (pty: Pty) =>
  Effect.gen(function* () {
    const offset = pty.length();
    yield* pty.send(
      "read -s -P 'silent-fixture> ' fixture_value; test \"$fixture_value\" = private-fixture\r"
    );
    const started = yield* pty.waitFor(pty.mark("C"), offset);
    yield* pty.waitFor("silent-fixture> ", offset + started.indexOf(pty.mark("C")));
    const reading = pty.length();
    yield* pty.send("private-fixture\r");
    const output = yield* pty.waitFor(pty.mark("D;0"), reading);
    expect(output).not.toContain("\x1b]6973;");
    expect(output).not.toContain("private-fixture");
  });

test.skipIf(process.platform === "win32" || !fish)(
  "fish keeps its config, marks commands, and does not expose silent input",
  () =>
    withShell(fish!, (terminals, root) =>
      Effect.gen(function* () {
        const pty = yield* interact(terminals, root);
        const prompt = yield* pty.waitForPrompt();
        expect(prompt).toContain("fish-fixture> ");
        expect(prompt).toContain(pty.mark("A"));
        const offset = pty.length();
        yield* pty.send(`${command}; false\r`);
        const result = yield* pty.waitFor(pty.mark("D;1"), offset);
        const nextPrompt = offset + result.indexOf(pty.mark("D;1"));
        yield* pty.waitFor(pty.mark("B"), nextPrompt);
        const output = yield* pty.waitFor(pty.mark("C"), offset);
        expectCommand(pty, output, "fish-config", "D;1");

        yield* checkSilentRead(pty);
      })
    )
);

test.skipIf(process.platform === "win32" || !fish)(
  "fish's word erase cannot leave a stale shell report for the Client",
  () =>
    withShell(fish!, (terminals, root) =>
      Effect.gen(function* () {
        const pty = yield* interact(terminals, root);
        yield* pty.waitForPrompt();
        const offset = pty.length();
        yield* pty.send("printf '%s\\n' kept discarded");
        yield* pty.waitFor("discarded", offset);
        yield* pty.send("\x17\r");
        const output = yield* pty.waitFor(pty.mark("D;0"), offset);
        expect(output).toContain("\rkept\r\n");
        expect(output).not.toContain("\x1b]6973;");
      })
    )
);

test.skipIf(process.platform === "win32" || !zsh)(
  "turning off the Host setting and passing explicit argv both keep the original shell",
  () =>
    withShell(zsh!, (terminals, root) =>
      Effect.gen(function* () {
        const settings = hostSettings(join(root, "host-settings.json"));
        const explicit = yield* interact(terminals, root, [zsh!, "-l"]);
        settings.set("terminal.shellIntegration", false);
        const disabled = yield* interact(terminals, root);

        for (const pty of [explicit, disabled]) {
          yield* pty.waitFor("zsh-fixture> ");
          yield* pty.send(`${command}; exit\r`);
          const output = yield* pty.waitFor("<exit 0>");
          expect(output).toContain("VALUE=<env-profile-rc-login>");
          expect(output).not.toContain("\x1b]133;");
          expect(output).not.toContain("\x1b]6973;");
        }
      })
    )
);

for (const [name, program] of [
  ["zsh", zsh],
  ["bash", bash],
  ["fish", fish],
  ["system bash", process.platform === "darwin" && bash !== "/bin/bash" ? "/bin/bash" : null],
] as const) {
  test.skipIf(process.platform === "win32" || !program)(
    `${name} keeps the Terminal nonce out of startup and child environments`,
    () =>
      withShell(program!, (terminals, root) =>
        Effect.gen(function* () {
          const inspect = `/usr/bin/env | /usr/bin/grep -E '^(POLARIS_SHELL_INTEGRATION_NONCE|_polaris_nonce)=' || echo '[startup-clean]'`;

          if (program === zsh) {
            writeFileSync(
              join(root, "custom zsh/.zshenv"),
              `${inspect}
printf 'nonce-fixture\n' > /dev/null
export PS1='zsh-fixture> '
`
            );
          } else if (program === fish) {
            writeFileSync(
              join(root, "home/fish/config.fish"),
              `${inspect}
function fish_prompt; printf 'fish-fixture> '; end
`
            );
          } else {
            writeFileSync(
              join(root, "home/.bash_profile"),
              `${inspect}
export PS1='bash-fixture> '
`
            );
          }

          const pty = yield* interact(terminals, root);
          const startup = yield* pty.waitForPrompt();

          if (program === fish) {
            const dir = readdirSync(root).find((entry) => entry.startsWith("shell-integration-"));

            if (dir === undefined) throw new Error("missing Fish bootstrap directory");
            expect(readdirSync(join(root, dir)).some((entry) => entry.startsWith("nonce-"))).toBe(
              false
            );
          }

          expect(startup.includes("[startup-clean]")).toBe(true);
          const nonce = pty.nonce();

          if (nonce === undefined)
            throw new Error("attach did not provide Shell Integration metadata");
          const offset = pty.length();
          yield* pty.send("/usr/bin/env\r");
          const after = yield* pty.waitFor(pty.mark("B"), offset);

          const controls = new RegExp(
            `${OSC_PREFIX[0]}\\](?:7|133|6973);[^${OSC_BEL}]*${OSC_BEL}`,
            "g"
          );

          const plainOutput = after.replace(controls, "");
          expect(plainOutput.includes(nonce)).toBe(false);
          expect(plainOutput.includes("POLARIS_SHELL_INTEGRATION_NONCE=")).toBe(false);
          expect(plainOutput.includes("_polaris_nonce=")).toBe(false);
        })
      )
  );
}

test.skipIf(process.platform === "win32" || !zsh)(
  "open and both attach modes carry the same Terminal nonce as metadata",
  () =>
    withShell(zsh!, (terminals, root) => {
      const layer = TerminalRpcsLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(Terminals, terminals),
            EventStore.layerSqlite(":memory:"),
            makeFakeBlobChannel().layer
          )
        )
      );

      return Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(TerminalRpcs);

        const opened = yield* client["terminal.open"]({
          cwd: root,
          cols: 80,
          rows: 24,
          argv: null,
        });

        const json = Option.getOrThrow(
          yield* client["terminal.attach"](opened).pipe(Stream.runHead)
        );

        yield* client["terminal.input"]({
          terminalId: opened.terminalId,
          data: new TextEncoder().encode("exit\r"),
        });

        const binary = Option.getOrThrow(
          yield* client["terminal.attachBinary"](opened).pipe(Stream.runHead)
        );

        if (!(Predicate.isTagged(json, "Output") && Predicate.isTagged(binary, "Output")))
          throw new Error("missing the first attach Output");

        expect(opened.shellIntegrationNonce !== undefined).toBe(true);
        expect(json.shellIntegrationNonce === opened.shellIntegrationNonce).toBe(true);
        expect(binary.shellIntegrationNonce === opened.shellIntegrationNonce).toBe(true);
      }).pipe(Effect.provide(layer), Effect.scoped);
    })
);
