import {
  encodeShellAcceptRequest,
  OSC_BEL,
  OSC_PREFIX,
  SHELL_ACCEPT_INTRODUCER,
} from "@polaris/protocol";
import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { makeTerminalsWith, TerminalItem, Terminals } from "./Terminals.ts";
import { stillWaiting } from "../../../../tooling/test/stillWaiting.ts";

const oscPattern = new RegExp(`${OSC_PREFIX[0]}\\](?:7|133|6973);[^${OSC_BEL}]*${OSC_BEL}`, "g");

const zsh = Bun.which("zsh");

const bash = Bun.which("bash");

const fish = Bun.which("fish");

const shellMajor = (program: string) =>
  Number(
    Bun.spawnSync([program, "--version"])
      .stdout.toString()
      .match(/version (\d+)/)?.[1]
  );

const withShell = async (
  program: string,
  run: (terminals: Terminals["Service"], root: string) => Effect.Effect<void, unknown, never>
) => {
  const root = newTempDir("polaris-sec-");
  const home = join(root, "home");
  const rc = join(root, "zsh");

  const oldEnv = {
    HOME: process.env.HOME,
    ZDOTDIR: process.env.ZDOTDIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    fish_features: process.env.fish_features,
    BASH_SILENCE_DEPRECATION_WARNING: process.env.BASH_SILENCE_DEPRECATION_WARNING,
    LC_ALL: process.env.LC_ALL,
  };

  try {
    mkdirSync(home);
    mkdirSync(rc);
    mkdirSync(join(home, "fish"));
    Object.assign(process.env, {
      HOME: home,
      ZDOTDIR: rc,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      fish_features: "no-query-term",
      BASH_SILENCE_DEPRECATION_WARNING: "1",
      LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
    });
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

const interact = Effect.fnUntraced(function* (terminals: Terminals["Service"], cwd: string) {
  const id = yield* terminals.open({ cwd, cols: 100, rows: 24, argv: null });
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

  const waitFor = (text: string, from = 0, stripOsc = false) =>
    Effect.gen(function* () {
      const redact = (value: string) =>
        nonce === undefined ? value : value.replaceAll(nonce, "<nonce>");

      const arrived = stillWaiting(
        () => `${JSON.stringify(redact(text))} in ${JSON.stringify(redact(output.slice(from)))}`
      );

      const shown = () =>
        stripOsc ? output.slice(from).replace(oscPattern, "") : output.slice(from);

      while (!shown().includes(text)) yield* Effect.sleep("20 millis");
      arrived();

      return output.slice(from);
    });

  const osc = (code: number, data: string) => `\x1b]${code};${data};polaris-nonce=${nonce}\x07`;

  return {
    nonce: () => nonce!,
    mark: (value: string) => osc(133, value),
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

type Pty = Effect.Success<ReturnType<typeof interact>>;

const waitForCommandPrompt = (pty: Pty, from: number) =>
  Effect.gen(function* () {
    const started = yield* pty.waitFor(pty.mark("C"), from);
    yield* pty.waitFor(pty.mark("B"), from + started.indexOf(pty.mark("C")) + pty.mark("C").length);

    return yield* pty.waitFor(pty.mark("C"), from);
  });

/** Waits in a child process: the pause is the behaviour under test, not a wait for something. */
const pause = (seconds: number) =>
  Effect.promise(() => Bun.spawn(["/bin/sleep", String(seconds)]).exited);

const setupRc = (program: string, root: string, extra = "") => {
  const cap = `cap() { printf 'CAP=<%s>\\n' "$*"; }; ${extra}\n`;

  if (program === zsh) {
    writeFileSync(
      join(root, "zsh/.zshenv"),
      "export PS1='zsh-fixture> ' PROMPT='zsh-fixture> ' prompt='zsh-fixture> '\n"
    );
    writeFileSync(join(root, "zsh/.zshrc"), `bindkey -e; ${cap}`);
  } else if (program === fish) {
    writeFileSync(
      join(root, "home/fish/config.fish"),
      `function fish_prompt; printf 'fish-fixture> '; end\nfunction cap; printf 'CAP=<%s>\\n' (string join ' ' -- $argv); end\n${extra}\n`
    );
  } else {
    writeFileSync(
      join(root, "home/.bash_profile"),
      `export PS1='bash-fixture> '; HISTFILE=/dev/null; ${cap}`
    );
  }
};

// V-173: prompt updates must never leak the Terminal nonce into child environments.
const envProbe = "/usr/bin/env | /usr/bin/tr '\\033\\007' '__'";

for (const [name, program, cmd] of [
  ["zsh", zsh, `PS1="(venv) $PS1"; prompt="(v2) $prompt"; PROMPT="(v3) $PROMPT"; ${envProbe}\r`],
  ["bash", bash, `PS1="(venv) $PS1"; ${envProbe}\r`],
  [
    "system bash",
    process.platform === "darwin" && bash !== "/bin/bash" ? "/bin/bash" : null,
    `PS1="(venv) $PS1"; ${envProbe}\r`,
  ],
  ["fish", fish, `${envProbe}\r`],
] as const) {
  test.skipIf(process.platform === "win32" || !program)(
    `${name} never leaks the Terminal nonce into child env after prompt updates`,
    () =>
      withShell(program!, (terminals, root) =>
        Effect.gen(function* () {
          setupRc(program!, root);
          const pty = yield* interact(terminals, realpathSync(root));
          yield* pty.waitForPrompt();
          const nonce = pty.nonce();
          const first = pty.length();
          yield* pty.send(cmd);
          const out1 = yield* waitForCommandPrompt(pty, first);
          expect(out1.replace(oscPattern, "").includes(nonce)).toBe(false);

          if (program !== fish) {
            const reexport = pty.length();
            yield* pty.send('export PS1="(venv) $PS1"\r');
            yield* waitForCommandPrompt(pty, reexport);
            const second = pty.length();
            yield* pty.send(`${envProbe}\r`);
            const out2 = yield* waitForCommandPrompt(pty, second);
            expect(out2.replace(oscPattern, "").includes(nonce)).toBe(false);
          }
        })
      )
  );
}

// V-178: an embedded NUL byte inside an otherwise valid accept request must be rejected.
for (const [name, program] of [
  ["zsh", zsh],
  ["bash", bash && shellMajor(bash) >= 4 ? bash : null],
  ["fish", fish && shellMajor(fish) < 4 ? fish : null],
] as const) {
  test.skipIf(process.platform === "win32" || !program)(
    `${name} accept widget rejects an embedded NUL byte inside a valid request`,
    () =>
      withShell(program!, (terminals, root) =>
        Effect.gen(function* () {
          setupRc(program!, root);
          const pty = yield* interact(terminals, realpathSync(root));
          yield* pty.waitForPrompt();

          const valid = encodeShellAcceptRequest(
            { expected: "keep", replacement: "pwned", separator: false },
            pty.nonce()
          );

          if (valid === null) throw new Error("failed to encode accept request");
          const withNul = `${valid.slice(0, -1)}\x00_`;
          const start = pty.length();
          yield* pty.send(`cap keep${withNul}z`);
          const seen = yield* pty.waitFor("z", start, true);
          expect(seen).not.toContain("pwned");
          expect(seen).not.toContain(pty.mark("C"));
          yield* pty.send("\r");
          const done = yield* waitForCommandPrompt(pty, start);
          // Fish 3's binding ends at the stray byte; zsh and Bash swallow the whole request.
          expect(done).toContain(program === fish ? "CAP=<keep_z>" : "CAP=<keepz>");
          expect(done).not.toContain("pwned");
        })
      )
  );
}

// V-179: fish 3 exits polaris_accept on truncated requests and handles multiline mismatch cleanly.
test.skipIf(process.platform === "win32" || !fish || shellMajor(fish) >= 4)(
  "fish 3 recovers from truncated accept requests and multiline expected mismatches",
  () =>
    withShell(fish!, (terminals, root) =>
      Effect.gen(function* () {
        setupRc(fish!, root);
        const pty = yield* interact(terminals, realpathSync(root));
        yield* pty.waitForPrompt();

        const truncStart = pty.length();
        yield* pty.send("cap ok");
        yield* pty.waitFor("ok", truncStart, true);
        yield* pty.send(`${SHELL_ACCEPT_INTRODUCER}01x 123\r`);
        expect(yield* waitForCommandPrompt(pty, truncStart)).toContain("CAP=<ok 123>");

        const promptResetStart = pty.length();
        yield* pty.send(
          `set -g _polaris_accept_mode default; set -g fish_bind_mode polaris_accept; emit fish_prompt; printf 'PMODE=<%s>\\n' "$fish_bind_mode"\r`
        );
        expect(yield* waitForCommandPrompt(pty, promptResetStart)).toContain("PMODE=<default>");

        const cancelResetStart = pty.length();
        yield* pty.send(
          `set -g _polaris_accept_mode default; set -g fish_bind_mode polaris_accept; emit fish_cancel; printf 'CMODE=<%s>\\n' "$fish_bind_mode"\r`
        );
        expect(yield* waitForCommandPrompt(pty, cancelResetStart)).toContain("CMODE=<default>");

        const mmStart = pty.length();

        const mismatch = encodeShellAcceptRequest(
          { expected: "a b", replacement: "pwn", separator: false },
          pty.nonce()
        );

        if (mismatch === null) throw new Error("failed to encode mismatch request");
        yield* pty.send(`printf 'ML=<%s>\\n' 'a\x1b\rb${mismatch}'\r`);
        const mmOut = yield* waitForCommandPrompt(pty, mmStart);
        expect(mmOut).toContain("ML=<a\r\nb>");
        expect(mmOut).not.toContain("test:");
        expect(mmOut).not.toContain("pwn");
      })
    )
);

// V-170: a request the widget can't take whole must not leave its nonce typed on the line.
for (const [name, program] of [
  ["zsh", zsh],
  ["bash", bash && shellMajor(bash) >= 4 ? bash : null],
] as const) {
  test.skipIf(process.platform === "win32" || !program)(
    `${name} never types the rest of an accept request that is late or spoiled`,
    () =>
      withShell(program!, (terminals, root) =>
        Effect.gen(function* () {
          setupRc(program!, root);
          const pty = yield* interact(terminals, realpathSync(root));
          yield* pty.waitForPrompt();

          const request = encodeShellAcceptRequest(
            { expected: "keep", replacement: "kept", separator: false },
            pty.nonce()
          );

          if (request === null) throw new Error("failed to encode accept request");
          const [head, tail] = [request.slice(0, 40), request.slice(40)];

          const late = pty.length();
          yield* pty.send(`cap keep${head}`);
          // Longer than the 0.25 s a byte once had: the time itself is what's under test.
          yield* pause(0.6);
          yield* pty.send(`${tail}z\r`);
          expect(yield* waitForCommandPrompt(pty, late)).toContain("CAP=<keptz>");

          const spoiled = pty.length();
          yield* pty.send(`cap keep${head}\x00${tail}z`);
          yield* pty.waitFor("z", spoiled, true);
          yield* pty.send("\r");
          expect(yield* waitForCommandPrompt(pty, spoiled)).toContain("CAP=<keepz>");
        })
      )
  );
}

// V-171: Bash 4.0-4.3 learns that a command started only from a DEBUG trap.
const legacyBashPrompts = async (program: string, rc: string) => {
  const prompts: Array<{ readonly announced: boolean; readonly started: boolean }> = [];

  await withShell(program, (terminals, root) =>
    Effect.gen(function* () {
      setupRc(program, root, rc);
      const [dir] = readdirSync(root).filter((entry) => entry.startsWith("shell-integration-"));
      const script = join(root, dir!, "bash-rc");
      const modern = "elif (( BASH_VERSINFO[0] > 4 ||";
      const source = readFileSync(script, "utf8");

      // This Host has no Bash 4.0-4.3, so a newer one is sent down their branch. They run only the
      // first PROMPT_COMMAND entry; a Linux Host's systemd adds a second.
      const legacy = "\n  _polaris_trap=idle\n";
      expect(source).toContain(modern);
      expect(source).toContain(legacy);
      writeFileSync(
        script,
        source
          .replace(modern, "elif (( BASH_VERSINFO[0] > 99 ||")
          .replace(legacy, `\n  PROMPT_COMMAND=("\${PROMPT_COMMAND[0]-}")${legacy}`)
      );

      const pty = yield* interact(terminals, realpathSync(root));
      const announce = `accept;1;polaris-nonce=`;
      const first = yield* pty.waitForPrompt();

      // The next prompt is the first after the command's own output.
      const ran = Effect.fnUntraced(function* (line: string, shown: string) {
        const start = pty.length();
        yield* pty.send(`${line}\r`);
        const before = yield* pty.waitFor(shown, start);
        const at = before.indexOf(shown);

        return before.slice(0, at) + (yield* pty.waitFor(pty.mark("B"), start + at));
      });

      const second = yield* ran("cap one", "CAP=<one>");
      const third = yield* ran("trap ':' DEBUG; cap two", "CAP=<two>");

      prompts.push(
        ...[first, second, third].map((output) => ({
          announced: output.includes(announce),
          started: output.includes(pty.mark("C")),
        }))
      );
    })
  );

  return prompts;
};

test.skipIf(process.platform === "win32" || !bash || shellMajor(bash) < 4)(
  "legacy bash announces accept only while its own DEBUG trap reports commands",
  async () => {
    expect(await legacyBashPrompts(bash!, "")).toEqual([
      { announced: true, started: false },
      { announced: true, started: true },
      { announced: false, started: true },
    ]);
  }
);

test.skipIf(process.platform === "win32" || !bash || shellMajor(bash) < 4)(
  "legacy bash with the user's own DEBUG trap never announces accept",
  async () => {
    const users = await legacyBashPrompts(bash!, "trap ':' DEBUG;");

    expect(users.map(({ announced }) => announced)).toEqual([false, false, false]);
  }
);
