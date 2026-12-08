import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { OwnedProcessTree, running, stopPosixTree } from "../../platform/reaper/tree.ts";
import { spawnAgent } from "./AgentConnection.ts";

const startUnresponsiveAgent = () =>
  Bun.spawn(
    [
      process.execPath,
      "-e",
      `process.stdin.once("data", (input) => {
        const { id } = JSON.parse(input.toString());
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: 1 } }));
      });
      await Bun.sleep(15_000);`,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" }
  );

test("an unretired live helper reports an unconfirmed ACP exit even while stdout stays open", async () => {
  const child = startUnresponsiveAgent();
  const root = { pid: 10, exitCode: 0, signalCode: null };
  const helper = { parentPid: 1, group: 20, started: "same-owner helper", dead: false };
  const signals = new Set<NodeJS.Signals>();

  const tree = new OwnedProcessTree(root.pid, {
    children: () => [],
    status: (pid) => (pid === 20 ? helper : undefined),
    signal: (_, signal) => void signals.add(signal),
  });

  let retirement: Promise<boolean> | undefined;

  const retire = () =>
    (retirement ??= stopPosixTree(root, tree, () => tree.remember([[20, helper.started]]), 25));

  try {
    const { reason, error } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* spawnAgent(
            { harness: "fx", argv: [], clientVersion: "0.0.0", dedicated: true },
            () => ({ child, retire })
          );

          yield* connection.stop;
          const error = yield* Effect.flip(connection.awaitExit);
          const reason = yield* Deferred.await(connection.closed);

          return { reason, error: error.message };
        })
      ).pipe(Effect.timeout("2 seconds"))
    );

    expect(reason).toBe("fx tool process exit could not be confirmed");
    expect(error).toBe(reason ?? "missing reason");
    expect(await retire()).toBe(false);
    expect(running(child)).toBe(true);
    expect(signals).toEqual(new Set(["SIGTERM", "SIGKILL"]));
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
});
