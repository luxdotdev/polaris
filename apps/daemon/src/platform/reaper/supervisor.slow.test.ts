import { expect, test } from "bun:test";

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
