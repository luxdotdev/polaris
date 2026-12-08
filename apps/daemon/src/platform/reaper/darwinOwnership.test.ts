import { expect, test } from "bun:test";
import { readLines } from "../../lines.ts";
import { processStatus } from "../processTable.ts";
import { ownedProcesses, processUniqueId } from "./darwinOwnership.ts";
import { spawnOwnedProcess } from "./index.ts";

const open = () =>
  spawnOwnedProcess(["/bin/sh", "-c", "/bin/sleep 15 & printf '%s\\n' \"$!\"; wait"], {
    env: {},
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });

const helperOf = async (stdout: ReadableStream<Uint8Array>) => {
  const lines = readLines(stdout);

  try {
    const helper = Number((await lines.next()).value);

    if (!Number.isInteger(helper) || helper <= 1) throw new Error("Missing sleep PID");

    return helper;
  } finally {
    await lines.return(undefined);
  }
};

test.skipIf(process.platform !== "darwin")(
  "macOS assigns Apple helpers to their own invocation without using environment markers",
  async () => {
    const first = open();
    const second = open();

    try {
      const [helper, unrelated] = await Promise.all([
        helperOf(first.child.stdout),
        helperOf(second.child.stdout),
      ]);

      const identities = ownedProcesses(processUniqueId(first.child.pid)).map(([pid]) => pid);
      expect(identities).toContain(helper);
      expect(identities).not.toContain(unrelated);

      expect(await first.retire()).toBe(true);
      expect(processStatus(helper)?.dead ?? true).toBe(true);
      expect(processStatus(unrelated)?.dead).toBe(false);
    } finally {
      await Promise.all([first.retire(), second.retire()]);
    }
  }
);

test.skipIf(process.platform !== "darwin")(
  "the supervisor still owns an Apple helper after its CLI exits",
  async () => {
    const owned = spawnOwnedProcess(
      ["/bin/sh", "-c", "/bin/sleep 15 & printf '%s\\n' \"$!\"; read -r done"],
      { env: {}, stdin: "pipe", stdout: "pipe", stderr: "ignore" }
    );

    try {
      const helper = await helperOf(owned.child.stdout);
      const owner = processUniqueId(owned.child.pid);
      // Pause only the supervisor so we can inspect the helper before retirement signals it.
      owned.child.kill("SIGSTOP");

      try {
        await owned.child.stdin.end();
        const deadline = performance.now() + 1_000;

        while (processStatus(helper)?.parentPid !== 1 && performance.now() < deadline)
          await Bun.sleep(10);
        expect(processStatus(helper)?.parentPid).toBe(1);
        expect(ownedProcesses(owner).map(([pid]) => pid)).toContain(helper);
      } finally {
        owned.child.kill("SIGCONT");
      }

      expect(await owned.retire()).toBe(true);
      expect(processStatus(helper)?.dead ?? true).toBe(true);
    } finally {
      await owned.retire();
    }
  }
);
