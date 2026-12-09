import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import type { Scenario } from "./fakeAgent.ts";

// On Windows an undetached child joins its parent's kill-on-close Job (libuv) and dies with it.
const spawnTool = (log: string, ready: string, detached: boolean) =>
  Bun.spawn([process.execPath, import.meta.path, "tool", log, ready], {
    detached,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });

const waitUntilReady = async (ready: string) => {
  while (!existsSync(ready)) await Bun.sleep(5);
};

export const startFakeTool = async (log: string, kind: NonNullable<Scenario["spawnTool"]>) => {
  const ready = `${log}-${process.pid}.ready`;

  if (kind === "orphaned") {
    const parent = Bun.spawn([process.execPath, import.meta.path, "parent", log, ready], {
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });

    if ((await parent.exited) !== 0) throw new Error("fake tool parent did not start the tool");
  } else {
    spawnTool(log, ready, kind === "detached");
    await waitUntilReady(ready);
  }
};

if (import.meta.main) {
  const [kind, log, ready] = process.argv.slice(2);

  if (!log || !ready) throw new Error("fake tool requires its fixture paths");

  if (kind === "parent") {
    spawnTool(log, ready, true).unref();
    await waitUntilReady(ready);
  } else {
    process.on("SIGTERM", () =>
      appendFileSync(log, `${JSON.stringify({ method: "fake/tool-term" })}\n`)
    );
    appendFileSync(
      log,
      `${JSON.stringify({ method: "fake/tool", params: { pid: process.pid } })}\n`
    );
    writeFileSync(ready, "");
    setTimeout(() => process.exit(0), 60_000);
  }
}
