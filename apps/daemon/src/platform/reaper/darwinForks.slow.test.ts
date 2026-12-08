import { expect, test } from "bun:test";
import { readLines } from "../../lines.ts";
import { watchForks } from "./darwinForks.ts";

test.skipIf(process.platform !== "darwin")(
  "the macOS watcher observes forks while the watched parent is still alive",
  async () => {
    const watcher = watchForks();

    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        [
          "await Bun.stdin.text();",
          "await Bun.spawn(['/usr/bin/true']).exited;",
          "console.log('forked');",
          "await Bun.sleep(30_000);",
        ].join("\n"),
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "inherit" }
    );

    try {
      expect(watcher?.watch(child.pid)).toBe(true);
      expect(watcher?.poll()).toBeUndefined();
      void child.stdin.end();
      const stdout = readLines(child.stdout);
      expect((await stdout.next()).value).toBe("forked");
      expect(child.exitCode).toBeNull();
      expect(watcher?.poll()).toEqual({ forks: new Set([child.pid]), complete: true });
      await stdout.return(undefined);
    } finally {
      watcher?.close();
      child.kill("SIGKILL");
      await child.exited;
    }
  }
);
