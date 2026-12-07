import { expect, test } from "bun:test";
import { readLines } from "../../lines.ts";
import { processStatus } from "../processTable.ts";
import { collectUntilRetired } from "./command.ts";
import { spawnOwnedProcess } from "./index.ts";

if (process.platform === "darwin") {
  test.each([
    ["holds stdout open", ""],
    ["closes stdout", " >/dev/null"],
  ])("macOS retires the shell helper after its CLI exits (%s)", async (_, redirect) => {
    const owned = spawnOwnedProcess(
      ["/bin/sh", "-c", `/bin/sh -c '/bin/sleep 30; :'${redirect} & printf '%s\\n' "$!"`],
      { env: {}, stdin: "ignore", stdout: "pipe", stderr: "ignore" }
    );

    const stdout = readLines(owned.child.stdout);
    let helperPid = 0;

    try {
      helperPid = Number((await stdout.next()).value);
      expect(helperPid).toBeGreaterThan(1);
      expect(await owned.child.exited).toBe(0);

      const result = await collectUntilRetired(
        owned,
        { signal: new AbortController().signal, timeoutMs: 500 },
        async () => ((await stdout.next()).done ? "eof" : "extra output"),
        (reason) => reason
      );

      expect({ result, helperDead: processStatus(helperPid)?.dead ?? true }).toEqual({
        result: "eof",
        helperDead: true,
      });
    } finally {
      if (processStatus(helperPid)?.group === owned.child.pid || owned.child.exitCode === null) {
        try {
          process.kill(-owned.child.pid, "SIGKILL");
        } catch {
          // The test group already exited.
        }
      }

      await stdout.return(undefined);
    }
  });
}
