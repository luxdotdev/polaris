import { describe, expect, test } from "bun:test";
import { processTree, procReader } from "./proc.ts";

describe("procReader", () => {
  test("walks children", async () => {
    const child = Bun.spawn(
      [process.execPath, "-e", "console.log('ready'); setInterval(() => {}, 60_000)"],
      { stdout: "pipe" }
    );

    try {
      const reader = child.stdout.getReader();
      let seen = "";

      while (!seen.includes("ready")) {
        const chunk = await reader.read();

        if (chunk.done) break;
        seen += new TextDecoder().decode(chunk.value);
      }

      reader.releaseLock();
      expect(processTree(process.pid)).toContain(child.pid);
      expect(procReader().read(child.pid)?.name.toLowerCase()).toContain("bun");
    } finally {
      child.kill();
      await child.exited;
    }
  });
});
