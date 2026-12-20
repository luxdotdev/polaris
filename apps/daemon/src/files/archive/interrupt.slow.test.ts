import { expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect, Fiber, Stream } from "effect";
import { tempDir, write } from "../../git/testing.ts";
import { handleArchive, handleStat } from "../FilesRpcs.ts";
import { directoryWorker } from "./reader.ts";

test("a blocked directory read leaves files.stat responsive and files.archive interruptible", async () => {
  const path = tempDir();
  const worker = new Worker(new URL("./blocked.testing.ts", import.meta.url).href);
  const closed = Promise.withResolvers<void>();
  worker.addEventListener("close", function onClose() {
    closed.resolve();
  });
  const reader = spyOn(directoryWorker, "start").mockReturnValue(worker);
  const scan = Effect.runFork(Stream.runDrain(handleArchive({ path })));

  try {
    const deadline = performance.now() + 2000;

    while (!existsSync(join(path, "entered")) && performance.now() < deadline) await Bun.sleep(5);
    expect(existsSync(join(path, "entered"))).toBe(true);
    const stat = await Effect.runPromise(handleStat({ path }));
    expect(stat.kind).toBe("directory");
    expect(existsSync(join(path, "returned"))).toBe(false);
    await Effect.runPromise(Fiber.interrupt(scan));
    expect(existsSync(join(path, "returned"))).toBe(false);

    write(path, "release", "");
    await closed.promise;
    expect(existsSync(join(path, "returned"))).toBe(true);
    expect(existsSync(join(path, "read-ahead"))).toBe(false);
  } finally {
    reader.mockRestore();
    worker.terminate();
    await Effect.runPromise(Fiber.interrupt(scan));
  }
});
