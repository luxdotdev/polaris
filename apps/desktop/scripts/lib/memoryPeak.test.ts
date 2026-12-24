import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, test } from "bun:test";
import { watchMemory } from "./memoryPeak.ts";

/** Holds 200 MiB of touched pages once a byte arrives, frees them on the next. */
const ALLOCATOR = `
let held = null;
process.stdin.on("data", () => {
  held = held === null ? new Uint8Array(200 * 1048576).fill(1) : null;
  if (held === null) Bun.gc(true);
  process.stdout.write("ok\\n");
});
process.stdout.write("ready\\n");
`;

const posix = process.platform === "darwin" || process.platform === "linux";

test.skipIf(!posix)("the peak footprint keeps memory the process has since freed", async () => {
  const child = spawn(process.execPath, ["-e", ALLOCATOR], { stdio: ["pipe", "pipe", "inherit"] });

  const step = async () => {
    child.stdin.write("x");
    await once(child.stdout, "data");
  };

  try {
    await once(child.stdout, "data");

    const watch = await watchMemory(child.pid ?? 0);
    const before = watch.before.footprintMiB ?? Number.NaN;
    const footprint = () => watch.latest().footprintMiB ?? Number.NaN;

    await step();

    while (footprint() - before < 150) await Bun.sleep(10);
    await step();

    while (footprint() - before > 100) await Bun.sleep(10);

    expect((watch.stop().footprintMiB ?? Number.NaN) - before).toBeGreaterThanOrEqual(150);
  } finally {
    child.kill();
  }
});
