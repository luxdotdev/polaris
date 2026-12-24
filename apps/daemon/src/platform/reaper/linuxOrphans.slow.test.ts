import { expect, test } from "bun:test";
import { processStatus } from "../processTable.ts";
import { spawnOwnedProcess } from "./index.ts";

/** An agent with a reparented tool and one that dropped its environment; it kills its parent on "kill". */
const AGENT = `
  const orphan = Bun.spawnSync(["sh", "-c", "setsid sleep 300 >/dev/null 2>&1 & echo $!"]);
  const scrubbed = Bun.spawn(["env", "-i", "/bin/sleep", "300"], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
  console.log([process.pid, Number(orphan.stdout.toString()), scrubbed.pid].join(" "));
  process.stdin.on("data", () => process.kill(process.ppid, "SIGKILL"));
  setInterval(() => {}, 1000);
`;

const spawnAgent = async () => {
  const owned = spawnOwnedProcess([process.execPath, "--no-env-file", "-e", AGENT], {
    env: process.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });

  const { value } = await owned.child.stdout.getReader().read();

  return { ...owned, pids: new TextDecoder().decode(value).trim().split(" ").map(Number) };
};

const alive = (pids: ReadonlyArray<number>) =>
  pids.filter((pid) => processStatus(pid)?.dead === false);

test.skipIf(process.platform !== "linux")(
  "killing a Linux supervisor stops its agent and tools, and nothing else",
  async () => {
    const killed = await spawnAgent();
    const other = await spawnAgent();

    try {
      expect(alive(killed.pids)).toHaveLength(3);
      void killed.child.stdin.write("kill");
      void killed.child.stdin.flush();
      await killed.child.exited;
      expect(killed.child.signalCode).toBe("SIGKILL");

      // The kill is found out, not confirmed: an orphan can drop its environment too.
      expect(await killed.retire()).toBe(false);
      expect(alive(killed.pids)).toEqual([]);
      expect(alive(other.pids)).toEqual(other.pids);
    } finally {
      await other.retire();

      for (const pid of alive([...killed.pids, ...other.pids])) process.kill(pid, "SIGKILL");
    }

    expect(alive(other.pids)).toEqual([]);
  }
);
