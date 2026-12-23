/**
 * Terminals across Daemon restarts, with a real fixture Daemon:
 * - an execve upgrade keeps the shell, its state, the scrollback, input,
 *   resize and the exit code;
 * - a crash ends terminals cleanly: the next Daemon reports them ended.
 */
import {
  OSC_BEL,
  OSC_PREFIX,
  SHELL_NONCE_FIELD,
  SHELL_PROMPT_OSC,
  ShellIntegrationNonce,
} from "@polaris/protocol";
import { afterEach, beforeEach, describe, expect } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { Effect, Schema } from "effect";
import { CommandRunner } from "../service/CommandRunner.ts";
import { runtimePlatform } from "../service/platform.ts";
import { requestUpgrade, runningDaemonPid } from "../service/upgrade.ts";
import { posixTest } from "../platform/testing.ts";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";

const fixture = join(import.meta.dir, "fixtures", "terminal-daemon.ts");

const platform = runtimePlatform();

let home: string;

let daemon: Subprocess | null = null;

const previousHome = process.env.POLARIS_HOME;

let started = 0;

const timeline: Array<string> = [];

const checkpoint = (step: string) =>
  timeline.push(`${step} @${Math.round(performance.now() - started)}ms`);

beforeEach(() => {
  started = performance.now();
  timeline.length = 0;
  home = newTempDir("polaris-term-up-");
  process.env.POLARIS_HOME = home;
});

afterEach(async () => {
  daemon?.kill("SIGKILL");
  await daemon?.exited;
  daemon = null;

  if (previousHome === undefined) delete process.env.POLARIS_HOME;
  else process.env.POLARIS_HOME = previousHome;
  await removeTempDirSettled(home);
});

const socketPath = () => join(home, "daemon.sock");

/** A request line for the fixture Daemon (see fixtures/terminal-daemon.ts). */
interface FixtureRequest {
  readonly op: "info" | "open" | "input" | "resize" | "read" | "list" | "environment" | "nonce";
  readonly id?: string;
  readonly cwd?: string;
  readonly text?: string;
  readonly cols?: number;
  readonly rows?: number;
}

const Info = Schema.Struct({ version: Schema.String, pid: Schema.Number, adopted: Schema.Boolean });

const Listed = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    cwd: Schema.String,
    exit: Schema.NullOr(Schema.Struct({ code: Schema.NullOr(Schema.Number) })),
    endedBy: Schema.NullOr(Schema.String),
  })
);

const Ok = Schema.Literal("ok");

const Nonce = Schema.NullOr(ShellIntegrationNonce);

const redactNonce = (text: string) =>
  text.replaceAll(/polaris-nonce=[0-9a-f]{32}/g, "polaris-nonce=<nonce>");

/** One request to the fixture Daemon, its reply parsed with `reply`. */
const call = <A>(request: FixtureRequest, reply: Schema.ConstraintDecoder<A>): Promise<A> =>
  new Promise((resolve, reject) => {
    const decode = Schema.decodeUnknownSync(Schema.fromJsonString(reply));
    const socket = createConnection(socketPath());
    let buffered = "";
    socket.setEncoding("utf8");
    socket.setTimeout(5_000, () => {
      socket.destroy(
        new Error(
          `${request.op}: no progress for 5s (${Buffer.byteLength(buffered)} reply bytes); ${timeline.join(", ")}`
        )
      );
    });
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      const newline = buffered.indexOf("\n");

      if (newline < 0) return;

      try {
        resolve(decode(buffered.slice(0, newline)));
      } catch (error) {
        reject(error);
      }

      socket.end();
    });
    socket.once("error", reject);
    socket.once("close", () => reject(new Error(`${request.op}: closed before answering`)));
  });

const waitFor = async (condition: () => boolean | Promise<boolean>, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;

  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("timed out");
    await Bun.sleep(30);
  }
};

const readUntil = async (id: string, needle: string | RegExp, from = 0) => {
  let text = "";
  await waitFor(async () => {
    text = await call({ op: "read", id }, Schema.String);

    return needle instanceof RegExp ? needle.test(text.slice(from)) : text.includes(needle, from);
  }).catch((cause) => {
    throw new Error(
      `waiting for ${redactNonce(String(needle))}; last replay tail: ${JSON.stringify(redactNonce(text).slice(-512))}; ${timeline.join(", ")}`,
      { cause }
    );
  });

  return text;
};

const start = async (version: string, shell?: string) => {
  daemon = Bun.spawn([process.execPath, fixture, "--as", version], {
    env: {
      ...process.env,
      POLARIS_HOME: home,
      POLARIS_TEST_TERMINAL_SHELL: shell,
      ZDOTDIR: home,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await waitFor(() => existsSync(socketPath()) && runningDaemonPid() !== null);
  await waitFor(() =>
    call({ op: "info" }, Info).then(
      () => true,
      () => false
    )
  );
};

describe("terminals across Daemon restarts", () => {
  posixTest("execve, which Windows upgrades don't use (ADR 0060)")(
    "an execve upgrade keeps the shell, its environment policy, scrollback, input, resize and exit code",
    async () => {
      const zsh = Bun.which("zsh");
      await start("1.0.0", zsh ?? undefined);
      checkpoint("Daemon ready");
      const id = await call({ op: "open", cwd: home }, Schema.String);

      const nonce = await call({ op: "nonce", id }, Nonce);

      const mark = (kind: "B" | "C") =>
        `${OSC_PREFIX}${SHELL_PROMPT_OSC};${kind}${SHELL_NONCE_FIELD}${nonce}${OSC_BEL}`;

      if (zsh !== null) {
        expect(nonce !== null).toBe(true);
        await readUntil(id, mark("B"));
      }

      await call({ op: "input", id, text: "X=kept; echo ready-$$\n" }, Ok);
      const before = await readUntil(id, /ready-\d+/);
      checkpoint("shell ready");
      const shellPid = before.match(/ready-(\d+)/)![1];

      const next = join(home, "polaris-2.0.0");
      writeFileSync(
        next,
        `#!/bin/sh
if [ "$1" = version ]; then echo "polaris 2.0.0 ${platform}"; exit 0; fi
exec "${process.execPath}" "${fixture}" --as 2.0.0
`
      );
      chmodSync(next, 0o755);

      const status = await Effect.runPromise(
        requestUpgrade({ pid: daemon!.pid, binary: next, version: "2.0.0" }).pipe(
          Effect.provide(CommandRunner.layer)
        )
      );

      checkpoint("upgrade returned");
      expect(status).toMatchObject({ state: "done", pid: daemon!.pid });
      expect(await call({ op: "info" }, Info)).toMatchObject({ version: "2.0.0", adopted: true });

      expect(await call({ op: "environment", id }, Schema.String)).toBe("user");
      expect((await call({ op: "nonce", id }, Nonce)) === nonce).toBe(true);

      // Same terminal id, scrollback replayed, same shell with its variables.
      expect(await call({ op: "read", id }, Schema.String)).toContain(`ready-${shellPid}`);
      await call({ op: "input", id, text: "echo $X-after-$$\n" }, Ok);
      const after = await readUntil(id, `kept-after-${shellPid}`);

      if (zsh !== null) {
        const commandOutput = `${mark("C")}kept-after-${shellPid}`;
        expect(after.includes(commandOutput)).toBe(true);
        await readUntil(id, mark("B"), after.indexOf(commandOutput) + commandOutput.length);
      }

      checkpoint("post-upgrade input replayed");
      await call({ op: "resize", id, cols: 100, rows: 40 }, Ok);
      // The adopted PTY resizes through stty, so the shell waits for the new size to land.
      await call(
        {
          op: "input",
          id,
          text: "until stty size | grep -q '^40 1'; do sleep 0.05; done; stty size\n",
        },
        Ok
      );
      await readUntil(id, "40 100");

      checkpoint("resize verified");

      // The final replay must survive a short socket write, including its trailing exit marker.
      await call({ op: "input", id, text: "printf '%65536s' ''; exit 3\n" }, Ok);
      checkpoint("exit input acknowledged");
      const final = await readUntil(id, "<exit 3>");
      expect(final.includes(" ".repeat(65_536))).toBe(true);
      const list = await call({ op: "list" }, Listed);
      expect(list.find((t) => t.id === id)).toMatchObject({ exit: { code: 3 }, endedBy: "exit" });
    },
    30_000
  );

  posixTest("the fixture Daemon serves a Unix socket path and a POSIX shell (ENG-318)")(
    "a crash ends terminals; the next Daemon reports them ended in their cwd",
    async () => {
      await start("1.0.0");
      const id = await call({ op: "open", cwd: home }, Schema.String);
      await call({ op: "input", id, text: "echo alive\n" }, Ok);
      await readUntil(id, "alive");
      daemon!.kill("SIGKILL");
      await daemon!.exited;

      await start("1.0.0");
      expect(await call({ op: "read", id }, Schema.String)).toBe("<exit null>");
      const list = await call({ op: "list" }, Listed);
      expect(list.find((t) => t.id === id)).toMatchObject({
        cwd: home,
        exit: { code: null },
        endedBy: "daemon-restart",
      });
    },
    30_000
  );
});
