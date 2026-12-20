import { describe, expect, test } from "bun:test";
import {
  envValue,
  killTree,
  normalizeWindowsEnv,
  ownProcessGroup,
  shellCommand,
  tarProgram,
  taskkillArgv,
} from "./processes.ts";
import { childProcesses } from "./windowsNative.ts";

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

const waitUntil = async (done: () => boolean, ms = 5000) => {
  const deadline = Date.now() + ms;

  while (!done() && Date.now() < deadline) await Bun.sleep(20);

  return done();
};

describe("the Windows environment", () => {
  test("Path becomes PATH, so a copy of the environment still has it", () => {
    const env = { Path: "C:\\bin;D:\\tools", ComSpec: "x" };
    normalizeWindowsEnv("win32", env);
    expect(Object.entries({ ...env })).toEqual([
      ["ComSpec", "x"],
      ["PATH", "C:\\bin;D:\\tools"],
    ]);
  });

  test("elsewhere a variable named Path is someone's own and stays", () => {
    const env = { Path: "/x", PATH: "/usr/bin" };
    normalizeWindowsEnv("darwin", env);
    expect(env).toEqual({ Path: "/x", PATH: "/usr/bin" });
  });

  test("a variable is found whatever case Windows kept it in", () => {
    expect(envValue({ SystemRoot: "D:\\Win" }, "SYSTEMROOT")).toBe("D:\\Win");
    expect(taskkillArgv(42, { SystemRoot: "D:\\Win" })[0]).toMatch(
      /^D:\\Win[\\/]System32[\\/]taskkill\.exe$/
    );
  });

  test("Windows unpacks with its own tar, whatever tar is first on PATH", () => {
    const env = { SystemRoot: "D:\\Win", Path: "C:\\Program Files\\Git\\usr\\bin" };

    expect(tarProgram("win32", env)).toMatch(/^D:\\Win[\\/]System32[\\/]tar\.exe$/);
  });
});

describe("shellCommand", () => {
  test("POSIX runs the line with /bin/sh -c", () => {
    expect(shellCommand("bun install && echo ok", "linux")).toEqual({
      argv: ["/bin/sh", "-c", "bun install && echo ok"],
      windowsVerbatimArguments: false,
    });
  });

  test("Windows runs it under ComSpec without AutoRun, quoted for /s", () => {
    expect(shellCommand('npm ci && echo "done"', "win32", { ComSpec: "C:\\W\\cmd.exe" })).toEqual({
      argv: ["C:\\W\\cmd.exe", "/d", "/s", "/c", '"npm ci && echo "done""'],
      windowsVerbatimArguments: true,
    });
  });

  test("the line's own operators and quotes reach the shell intact", async () => {
    const line =
      process.platform === "win32"
        ? 'echo one "two three" & echo four && exit /b 3'
        : "echo one '\"two three\"'; echo four && exit 3";

    const shell = shellCommand(line);

    const proc = Bun.spawn(shell.argv, {
      stdout: "pipe",
      windowsVerbatimArguments: shell.windowsVerbatimArguments,
    });

    const out = (await proc.stdout.text()).replaceAll("\r", "").replaceAll(/ +\n/g, "\n");
    expect({ out, code: await proc.exited }).toEqual({
      out: 'one "two three"\nfour\n',
      code: 3,
    });
  });
});

describe("killTree", () => {
  test("ends the process and what it started", async () => {
    const line =
      process.platform === "win32" ? "ping -n 600 127.0.0.1 >NUL" : "sleep 600 & echo $!; wait";

    const shell = shellCommand(line);

    const proc = Bun.spawn(shell.argv, {
      stdout: "pipe",
      detached: ownProcessGroup(),
      windowsVerbatimArguments: shell.windowsVerbatimArguments,
    });

    const grandchild =
      process.platform === "win32" ? await windowsChild(proc.pid) : await firstLinePid(proc.stdout);

    expect([isRunning(proc.pid), isRunning(grandchild)]).toEqual([true, true]);
    await killTree(proc.pid, "SIGKILL");
    await proc.exited;
    expect(await waitUntil(() => !isRunning(grandchild))).toBe(true);
  });
});

const firstLinePid = async (stdout: ReadableStream<Uint8Array>) => {
  const reader = stdout.getReader();
  let text = "";

  while (!text.includes("\n")) {
    const next = await reader.read();

    if (next.done) break;
    text += new TextDecoder().decode(next.value);
  }

  reader.releaseLock();

  return Number(text.trim());
};

/** The pid of `parent`'s `PING.EXE`, from a kernel process snapshot (a CIM query stalls on CI). */
const windowsChild = async (parent: number): Promise<number> => {
  let ping: number | undefined;

  const appeared = await waitUntil(() => {
    ping = childProcesses(parent).find((p) => p.exe.toUpperCase() === "PING.EXE")?.pid;

    return ping !== undefined;
  });

  if (!appeared || ping === undefined) throw new Error(`no child of ${parent} appeared`);

  return ping;
};
