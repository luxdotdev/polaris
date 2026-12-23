/** A real login shell behind a Daemon terminal, with fixture rc files, for the shell tests. */
import { encodeShellAcceptRequest, OSC_BEL, OSC_PREFIX } from "@polaris/protocol";
import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { TerminalItem, Terminals, terminalsLayer } from "./Terminals.ts";
import { stillWaiting } from "../../../../tooling/test/stillWaiting.ts";

export const oscPattern = new RegExp(
  `${OSC_PREFIX[0]}\\](?:7|133|6973);[^${OSC_BEL}]*${OSC_BEL}`,
  "g"
);

const anyOscPattern = new RegExp(`${OSC_PREFIX[0]}\\][^${OSC_BEL}]*${OSC_BEL}`, "g");

export const withShell = async (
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
        yield* run(yield* Terminals, root);
      }).pipe(
        Effect.provide(terminalsLayer({ stateDir: root, shellArgv: () => [program, "-l"] })),
        Effect.scoped
      )
    );
  } finally {
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

    await removeTempDirSettled(root);
  }
};

export const interact = Effect.fnUntraced(function* (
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
    seen: (from: number) => output.slice(from),
    length: () => output.length,
  };
});

export type Pty = Effect.Success<ReturnType<typeof interact>>;

export const encodeAccept = (pty: Pty, e: string, r: string, s: boolean, n = pty.nonce()!) => {
  const sequence = encodeShellAcceptRequest({ expected: e, replacement: r, separator: s }, n);

  if (sequence === null) throw new Error(`unencodable: ${r}`);

  return sequence;
};

export const waitForCommandPrompt = (pty: Pty, from: number) =>
  Effect.gen(function* () {
    const started = yield* pty.waitFor(pty.mark("C"), from);
    yield* pty.waitFor(pty.mark("B"), from + started.indexOf(pty.mark("C")) + pty.mark("C").length);

    return yield* pty.waitFor(pty.mark("C"), from);
  });

export const runLine = (
  pty: Pty,
  input: string,
  marker: string,
  expectedOut: string,
  submit = "\r"
) =>
  Effect.gen(function* () {
    const start = pty.length();
    yield* pty.send(input);
    const beforeEnter = yield* pty.waitFor(marker, start, true);
    expect(beforeEnter).not.toContain(pty.mark("C"));
    expect(beforeEnter.replace(anyOscPattern, "")).not.toContain("\x07");
    yield* pty.send(submit);
    const done = yield* waitForCommandPrompt(pty, start);
    expect(done).toContain(expectedOut);

    return done;
  });
