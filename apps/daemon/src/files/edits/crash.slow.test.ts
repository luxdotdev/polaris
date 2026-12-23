/** The edit journal across a real process kill at each durability point. */
import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "./testing.ts";

for (const point of ["prepared", "intent", "mutation", "receipt"] as const) {
  test(`SIGKILL at ${point} preserves receipt and permits version-guarded restart`, async () => {
    const f = await fixture();

    try {
      const r = await f.request([{ kind: "rename", oldUri: f.uri("a"), newUri: f.uri("c") }]);
      const input = join(f.home, "input.json");
      await writeFile(
        input,
        JSON.stringify({ journalRoot: join(f.home, "journal"), owner: f.owner, ...r, point })
      );

      const child = Bun.spawn([process.execPath, join(import.meta.dir, "crash-worker.ts"), input], {
        stdout: "pipe",
        stderr: "pipe",
      });

      // Windows has no signals: Bun terminates the worker with exit code 1 for a SIGKILL.
      expect(await child.exited).toBe(process.platform === "win32" ? 1 : 137);
      const known = (await f.coordinator().get(f.owner, "operation"))!;
      expect(known.receiptDurable).toBe(true);
      expect(
        (await f.coordinator().recover(f.owner, "operation", known.receiptRevision, "recover"))
          .state
      ).toBe("restored");
      expect(await readFile(join(f.root, "a"), "utf8")).toBe("alpha\r\n");
    } finally {
      await f.cleanup();
    }
  });
}
