import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { OwnedProcessTree, running, stopPosixTree } from "../../platform/reaper/tree.ts";
import { spawnAgent, type SessionRoute } from "./AgentConnection.ts";
import { spawnAgentProcess } from "./agentProcess.ts";
import { cursorTodoCall, cursorTodoSteps, cursorTodosRequest } from "./testing/cursor.ts";
import { fakeBinary } from "./testing/harness.ts";

const startUnresponsiveAgent = () => {
  const child = Bun.spawn(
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

  const output = new TransformStream<Uint8Array, Uint8Array>();
  const forwarded = child.stdout.pipeTo(output.writable, { preventClose: true });
  Object.defineProperty(child, "stdout", { value: output.readable });

  let drained: Promise<void> | undefined;

  const finishOutput = (lastLine?: string) =>
    (drained ??= forwarded.then(async () => {
      const writer = output.writable.getWriter();

      try {
        if (lastLine !== undefined) await writer.write(new TextEncoder().encode(`${lastLine}\n`));
        await writer.close();
      } finally {
        writer.releaseLock();
      }
    }));

  return { child, finishOutput };
};

test.each(["Stop", "unexpected exit"])(
  "%s reports an unretired ACP helper even while stdout stays open",
  async (ending) => {
    const { child, finishOutput } = startUnresponsiveAgent();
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

            if (ending === "Stop") yield* connection.stop;
            else child.kill("SIGKILL");

            const error = yield* Effect.flip(connection.awaitExit);
            const reason = yield* Deferred.await(connection.closed);

            return { reason, error: error.message };
          })
        ).pipe(Effect.timeout("2 seconds"))
      );

      expect(reason).toBe("fx tool process exit could not be confirmed");
      expect(error).toBe(reason ?? "missing reason");
      expect(await retire()).toBe(false);
      expect(running(child)).toBe(ending === "Stop");
      expect(signals).toEqual(new Set(["SIGTERM", "SIGKILL"]));
    } finally {
      if (running(child)) child.kill("SIGKILL");
      await child.exited;
      await finishOutput();
    }
  }
);

test("Cursor's unscoped to-do requests reach only the owner of an unambiguous tool call", async () => {
  const todos = [{ id: "one", content: "Check the result", status: "pending" }];
  const unknown = cursorTodosRequest("unknown", todos, false);

  const fake = fakeBinary({
    prompts: [
      {
        steps: [
          ...cursorTodoSteps("owned-by-b", todos, false, "b"),
          ...cursorTodoSteps("owned-by-closed", todos, false, "closed"),
          ...cursorTodoSteps("owned-by-a", todos, false, "a"),
          cursorTodoCall("ambiguous", todos, "a"),
          ...cursorTodoSteps("ambiguous", todos, false, "b"),
          {
            request: { ...unknown.request, params: { ...unknown.request.params, sessionId: "a" } },
          },
        ],
      },
      {
        steps: [
          cursorTodosRequest("owned-by-closed", todos, false),
          ...cursorTodoSteps("owned-by-closed", todos, false, "b"),
        ],
      },
    ],
  });

  const delivered: Array<[string, string]> = [];

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conn = yield* spawnAgent({
            harness: "cursor",
            argv: [fake.binary],
            clientVersion: "0.0.0",
          });

          const route = (sessionId: string): SessionRoute => ({
            onUpdate: () => {},
            onRequest: (id, method) => {
              delivered.push([sessionId, method]);
              Effect.runSync(conn.respond(id, { action: "cancel" }));
            },
            onCursorTodos: ({ toolCallId }) => {
              delivered.push([sessionId, toolCallId]);
            },
          });

          const prompt = conn.request("session/prompt", { sessionId: "a", prompt: [] });
          yield* conn.route("a", route("a"));
          yield* conn.route("b", route("b"));
          yield* Effect.scoped(conn.route("closed", route("closed")).pipe(Effect.andThen(prompt)));
          yield* prompt;
        })
      ).pipe(Effect.timeout("2 seconds"))
    );
    expect(delivered).toEqual([
      ["b", "owned-by-b"],
      ["closed", "owned-by-closed"],
      ["a", "owned-by-a"],
    ]);
    expect(
      fake
        .received()
        .filter((frame) => Number(frame.id) >= 1000)
        .map((frame) => frame.result)
    ).toEqual([{}, {}, {}, {}, {}, {}, {}]);
  } finally {
    fake.remove();
  }
});

test("a confirmed ACP exit drains buffered updates before closing", async () => {
  const { child, finishOutput } = startUnresponsiveAgent();
  const update = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } };
  const updates: Array<unknown> = [];

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* spawnAgent(
            { harness: "fx", argv: [], clientVersion: "0.0.0", dedicated: true },
            () => ({ child, retire: async () => true })
          );

          yield* connection.route("s1", {
            onUpdate: (value) => void updates.push(value),
            onRequest: () => {},
          });

          child.kill("SIGKILL");
          yield* connection.awaitExit;
          expect(Deferred.isDoneUnsafe(connection.closed)).toBe(false);
          yield* Effect.promise(() =>
            finishOutput(
              JSON.stringify({
                jsonrpc: "2.0",
                method: "session/update",
                params: { sessionId: "s1", update },
              })
            )
          );

          expect(yield* Deferred.await(connection.closed)).toStartWith("fx exited");
          expect(updates).toEqual([update]);
        })
      ).pipe(Effect.timeout("2 seconds"))
    );
  } finally {
    if (running(child)) child.kill("SIGKILL");
    await child.exited;
    await finishOutput();
  }
});

test("a prompt refused by a starved stdin socket (ENOBUFS) still reaches the agent, once and in order", async () => {
  const fake = fakeBinary({});
  let refusals = 2;

  // Bun's FileSink.write throws a socket's ENOBUFS synchronously, as macOS CI runners return it.
  const starved = (argv: ReadonlyArray<string>, dedicated: boolean) => {
    const spawned = spawnAgentProcess(argv, dedicated);
    const { stdin } = spawned.child;

    const write = (line: string) => {
      if (line.includes("session/prompt") && refusals-- > 0)
        throw Object.assign(new Error("ENOBUFS: no buffer space available, write"), {
          code: "ENOBUFS",
        });

      return stdin.write(line);
    };

    // SAFETY: AgentConnection only calls write, flush and end on the agent's stdin.
    const proxied = { write, flush: () => stdin.flush(), end: () => stdin.end() } as typeof stdin;
    Object.defineProperty(spawned.child, "stdin", { value: proxied });

    return spawned;
  };

  try {
    const methods = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conn = yield* spawnAgent(
            { harness: "copilot", argv: [fake.binary], clientVersion: "0.0.0" },
            starved
          );

          yield* conn.request("session/new", { cwd: fake.dir, mcpServers: [] });
          yield* conn.request("session/prompt", { sessionId: "fake-session", prompt: [] });
          yield* conn.request("session/set_mode", { sessionId: "fake-session", modeId: "x" });

          return fake.methods();
        })
      ).pipe(Effect.timeout("5 seconds"))
    );

    expect(methods).toEqual(["initialize", "session/new", "session/prompt", "session/set_mode"]);
  } finally {
    fake.remove();
  }
});
