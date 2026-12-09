import { expect, test } from "bun:test";
import { tempDir } from "../tempDir.testing.ts";
import { spawnOwnedProcess } from "./index.ts";

test("the supervisor fails closed when its startup gate is never opened", async () => {
  const module = JSON.stringify(new URL("./supervisor.ts", import.meta.url).href);

  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `
    import { runProcessSupervisor } from ${module};
    process.exit(await runProcessSupervisor([process.cwd(), process.execPath, "-e", "console.log('started')"], 25));
  `,
    ],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      ipc() {},
      signal: AbortSignal.timeout(1500),
    }
  );

  const [code, out, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  expect(code).toBe(1);
  expect(out).toBe("");
  expect(error).toContain("Timed out waiting to start the supervised process");
});

test("a supervisor refuses to launch in a directory other than the classified cwd", async () => {
  const expectedCanonicalCwd = tempDir();
  const cwd = tempDir();

  const launch = {
    cwd,
    expectedCanonicalCwd,
    env: {},
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    reportLaunch: true,
  } as const;

  const { child, retire } = spawnOwnedProcess(
    [process.execPath, "--no-env-file", "-e", "console.log('unexpected launch')"],
    launch
  );

  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect({ code, stdout, stderr }).toEqual({
      code: 1,
      stdout: "",
      stderr: "Invalid generator cwd\n",
    });
  } finally {
    await retire();
  }
});
