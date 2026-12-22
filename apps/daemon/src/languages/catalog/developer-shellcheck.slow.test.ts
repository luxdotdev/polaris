import { expect, test } from "bun:test";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { catalog } from "./index";
import { probeDeveloperShellCheck, shellCheckServerSettings } from "./developer-shellcheck";
import { posixTest } from "../../platform/testing.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";

const posixTools = posixTest(
  "the synthetic ShellCheck is a POSIX sh script with process groups and sessions (ENG-296)"
);

const fixture = async (body: string) => {
  const root = tempDir("polaris-synthetic-shellcheck-");
  const path = join(root, "shellcheck");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o700);

  return { path, root, input: { trusted: true, configuredPath: path, searchPath: [], cwd: root } };
};

test("current catalog requires Host ShellCheck and manages shfmt while ShellCheck downloads remain blocked", () => {
  const bash = catalog.integrations.find((entry) => entry.id === "bash")!;
  expect(bash.companions).toEqual(["shfmt"]);
  expect(bash.offered).toBe(true);

  const requirement = catalog.tools
    .find((entry) => entry.id === "bash-language-server")!
    .requirements.find((entry) => entry.id === "shellcheck")!;

  expect(requirement.required).toBe(true);
  expect(requirement.installCommands?.map((entry) => entry.command)).toEqual([
    "brew install shellcheck",
    "sudo apt install shellcheck",
  ]);
  expect(
    bash.developerCompanions?.some((companion) => companion.id === "shellcheck") ?? false
  ).toBe(false);
});

test("untrusted configured executables never run and Bash automatic discovery stays disabled", async () => {
  const f = await fixture('touch invoked; printf "ShellCheck\\nversion: 0.11.0\\n"');
  const fact = await probeDeveloperShellCheck({ ...f.input, trusted: false });
  expect(fact.status).toBe("trust-required");
  expect(await Bun.file(join(f.root, "invoked")).exists()).toBe(false);
  expect(shellCheckServerSettings(fact)).toEqual({ shellcheckPath: "" });
});

posixTools(
  "synthetic version fixture supports configured and explicit Host PATH discovery",
  async () => {
    const f = await fixture('printf "ShellCheck\\nversion: 0.11.0\\n"');

    for (const configuredPath of [f.path, null]) {
      const fact = await probeDeveloperShellCheck({
        ...f.input,
        configuredPath,
        searchPath: [".", f.root],
      });

      expect(fact.status).toBe("available");
      expect(fact.version).toBe("0.11.0");
      expect(shellCheckServerSettings(fact).shellcheckPath).toBe(fact.executable);
    }
  }
);

test("missing or invalid configured paths do not fall back to another executable", async () => {
  const f = await fixture('printf "ShellCheck\\nversion: 0.11.0\\n"');

  for (const configuredPath of ["shellcheck", join(f.root, "missing")]) {
    const fact = await probeDeveloperShellCheck({
      ...f.input,
      configuredPath,
      searchPath: [f.root],
    });

    expect(fact.status).toBe("missing-prerequisite");
    expect(fact.shellcheckDiagnostics).toBe(false);
  }
});

test("synthetic stale, malformed, failed and oversized output cannot enable diagnostics", async () => {
  for (const body of [
    'printf "ShellCheck\\nversion: 0.10.0\\n"',
    'printf "version: 0.11.0\\n"',
    "exit 1",
    'while :; do printf "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"; done',
  ]) {
    const f = await fixture(body);
    expect((await probeDeveloperShellCheck(f.input)).status).toBe("probe-failed");
  }
});

async function ownedPid(file: string) {
  const receipt = (await readFile(file, "utf8")).trim();
  const pid = Number(receipt);

  if (!/^[1-9][0-9]*$/.test(receipt) || !Number.isSafeInteger(pid) || pid > 0x7fff_ffff)
    throw new Error(`Incomplete or invalid PID receipt ${file}`);

  return pid;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

async function reaped(pid: number) {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
    if (!alive(pid)) return;
    await Bun.sleep(10);
  }

  throw new Error(`Fixture child ${pid} is still running`);
}

posixTools(
  "synthetic hung process trees are bounded and reaped",
  async () => {
    const f = await fixture(
      "/bin/sleep 30 &\necho $! > child.tmp\n/bin/mv child.tmp child.pid\nwait"
    );

    expect((await probeDeveloperShellCheck(f.input)).status).toBe("probe-failed");
    await reaped(await ownedPid(join(f.root, "child.pid")));
  },
  15000
);

// The fixture runs with no PATH, so its shebang names this machine's python3 outright.
const PYTHON = Bun.which("python3") ?? "/usr/bin/python3";

posixTools(
  "synthetic new-session held pipes fail closed; fixture owner reaps escaped descendants",
  async () => {
    for (const ending of [
      "print('ShellCheck\\nversion: 0.11.0', flush=True); os._exit(0)",
      "os._exit(1)",
      "print('x' * 8192, flush=True); time.sleep(30)",
      "time.sleep(30)",
    ]) {
      const f = await fixture("");
      await writeFile(
        f.path,
        `#!${PYTHON}
import os,time
pid=os.fork()
if pid==0:
 os.setsid()
 with open('escaped.tmp','w') as receipt: receipt.write(str(os.getpid()))
 os.replace('escaped.tmp','escaped.pid')
 time.sleep(30)
 os._exit(0)
while not os.path.exists('escaped.pid'): time.sleep(0.01)
${ending}
`
      );
      const receipt = join(f.root, "escaped.pid");

      try {
        const fact = await probeDeveloperShellCheck(f.input);

        expect(fact.status).toBe("probe-failed");
        expect(fact.shellcheckDiagnostics).toBe(false);
        expect(shellCheckServerSettings(fact)).toEqual({ shellcheckPath: "" });
        expect(alive(await ownedPid(receipt))).toBe(true);
      } finally {
        if (await Bun.file(receipt).exists()) {
          const pid = await ownedPid(receipt);

          if (alive(pid)) process.kill(pid, "SIGKILL");
          await reaped(pid);
        }
      }
    }
  },
  15000
);
