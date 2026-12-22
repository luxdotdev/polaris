import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  ChildProcess,
  type ChildProcessApi,
  type ScriptedProcess,
  type SpawnRequest,
} from "./process/index.ts";
import { loginShellPathAsync, userPathAsync } from "./userPath.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polaris-client-userpath-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const scripted = (script: (request: SpawnRequest) => ScriptedProcess): ChildProcessApi =>
  Effect.runSync(
    ChildProcess.useSync((service) => service).pipe(Effect.provide(ChildProcess.test(script)))
  );

/** A path that exists on disk so `loginShellArgv` treats it as an installed shell. */
const existingShell = () => {
  const shell = join(dir, "fakesh");
  writeFileSync(shell, "");

  return shell;
};

describe("userPathAsync", () => {
  test("a Dock-launched app's bare PATH gains the login shell's, ahead of /usr/bin", async () => {
    const home = join(dir, "home");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const shell = existingShell();
    const seen: Array<SpawnRequest> = [];

    const processes = scripted((request) => {
      seen.push(request);

      return {
        exit: {
          code: 0,
          stdout:
            "rc noise: no job control\n\n__POLARIS_PATH__/opt/homebrew/bin:/usr/bin__POLARIS_END__\n",
        },
      };
    });

    const path = await userPathAsync({
      env: { SHELL: shell, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home },
      processes,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.file).toBe(shell);
    expect(seen[0]?.args.slice(0, 3)).toEqual(["-i", "-l", "-c"]);
    expect(path.split(":").slice(0, 3)).toEqual(["/opt/homebrew/bin", "/usr/bin", "/bin"]);
    expect(path).toContain(join(home, ".local", "bin"));
  });

  test("a shell that hangs or is missing only costs the timeout, and the PATH is kept", async () => {
    const shell = existingShell();
    let fireTimeout: (() => void) | undefined;
    let scheduledMs: number | undefined;
    const spawned = Promise.withResolvers<void>();

    const processes = scripted(() => {
      spawned.resolve();

      return { hang: true };
    });

    const pending = loginShellPathAsync({
      env: { SHELL: shell },
      timeoutMs: 300,
      processes,
      schedule: (fn, ms) => {
        scheduledMs = ms;
        fireTimeout = fn;

        return () => {
          fireTimeout = undefined;
        };
      },
    });

    await spawned.promise;
    expect(scheduledMs).toBe(300);
    fireTimeout?.();
    expect(await pending).toBeNull();
    expect(
      await userPathAsync({ env: { SHELL: join(dir, "missing"), PATH: "/usr/bin", HOME: dir } })
    ).toStartWith("/usr/bin");
  });
});
