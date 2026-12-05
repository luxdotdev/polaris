import { afterAll, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import {
  applyAsideDelta,
  Command,
  CommandId,
  HostStreamItem,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
} from "@polaris/protocol";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { Effect, Fiber, Option, Predicate, Stream } from "effect";
import { makeRepo, removeTempDir, tempDir } from "../git/testing.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { BENCH_ANSWER } from "./bench.ts";

const dirs: Array<string> = [];

afterAll(() => {
  for (const dir of dirs) removeTempDir(dir);
});

/** The production Daemon on the scripted Harness and Aside runner, in a fresh home. */
const startDaemon = async () => {
  const home = tempDir("polaris-aside-home-");

  dirs.push(home);
  const socket = localEndpoint(home);

  const daemon = Bun.spawn(
    [process.execPath, resolve(import.meta.dir, "../main.ts"), "serve", "--foreground"],
    {
      env: {
        ...process.env,
        POLARIS_HOME: home,
        POLARIS_HOST_SOCKET: socket,
        POLARIS_BENCH_HARNESS: "1",
        CLAUDE_CONFIG_DIR: join(home, "claude"),
        CODEX_HOME: join(home, "codex"),
        POLARIS_SESSION_ID: undefined,
        POLARIS_BINARY: undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    }
  );

  const reader = daemon.stdout.getReader();
  let logs = "";

  while (!logs.includes("Daemon listening on")) {
    const chunk = await reader.read();

    if (chunk.done)
      throw new Error(`Daemon stopped: ${logs}\n${await new Response(daemon.stderr).text()}`);
    logs += new TextDecoder().decode(chunk.value);
  }

  reader.releaseLock();

  return { daemon, socket };
};

/** Whether `item` is the session event `tag`. */
const isEvent = (item: SessionStreamItem, tag: string) =>
  Predicate.isTagged(item, "Event") && item.envelope.event._tag === tag;

test("the Daemon announces Asides, lists /btw, and answers one over the session stream", async () => {
  const repo = await makeRepo();

  dirs.push(repo);
  const { daemon, socket } = await startDaemon();
  const sessionId = SessionId.make("aside-daemon-session");
  let commands = 0;

  try {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* connectRpc(yield* socketTransport(socket));

          const hello = yield* client.hello({
            clientName: "aside-test",
            clientVersion: "0",
            deviceLabel: "test",
            ...TEST_USER_KEY,
            capabilities: ["session.asides", "harness.commands"],
          });

          const dispatch = (command: Command) =>
            client.dispatch({ commandId: CommandId.make(`aside-${++commands}`), command });

          yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: "aside" }));

          const snapshot = yield* client
            .subscribeHost({ afterSequence: null })
            .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead);

          const workspace = Option.getOrThrow(snapshot).workspaces.find((w) => w.name === "aside");

          yield* dispatch(
            Command.cases.StartSession.make({
              sessionId,
              workspaceId: workspace!.id,
              harness: "codex",
              placement: SessionPlacement.cases.InPlace.make({}),
              permissionMode: "supervised",
              model: null,
              effort: null,
              prompt: `bench:${JSON.stringify({ items: 1, deltasPerItem: 0 })}`,
              attachments: [],
            })
          );

          const feed = () =>
            client.subscribeSession({ sessionId, afterSequence: null, turnLimit: null });

          yield* feed().pipe(
            Stream.takeUntil((item) => isEvent(item, "TurnEnded")),
            Stream.runDrain
          );

          // Subscribed before asking, so the whole answer arrives live.
          const seen: Array<SessionStreamItem> = [];

          const reading = yield* feed().pipe(
            Stream.tap((item) => Effect.sync(() => seen.push(item))),
            Stream.takeUntil((item) => isEvent(item, "AsideAnswered")),
            Stream.runDrain,
            Effect.forkScoped
          );

          while (!seen.some((item) => Predicate.isTagged(item, "Synchronized")))
            yield* Effect.sleep("10 millis");

          const ids = yield* client["aside.ask"]({ sessionId, question: "What is it doing?" });

          yield* Fiber.join(reading);

          const commandList = yield* client["harness.commands"]({
            harness: "codex",
            cwd: repo,
            refresh: false,
          });

          const after = yield* feed().pipe(
            Stream.filter((item) => Predicate.isTagged(item, "Snapshot")),
            Stream.runHead
          );

          return { capabilities: hello.capabilities, ids, seen, commandList, after };
        }).pipe(Effect.timeout("40 seconds"))
      )
    );

    expect(result.capabilities).toContain("session.asides");
    expect(
      result.commandList.commands.filter((c) => c.name === "btw").map((c) => c.action)
    ).toEqual(["aside"]);

    const streamed = result.seen.reduce(
      (answer, item) =>
        Predicate.isTagged(item, "AsideDelta") && item.entryId === result.ids.entryId
          ? applyAsideDelta(answer, item.offset, item.text)
          : answer,
      ""
    );

    expect(streamed).toBe(BENCH_ANSWER.join(""));
    expect(Option.getOrThrow(result.after).asides?.[0]).toMatchObject({
      id: result.ids.asideId,
      clearedAt: null,
      entries: [
        {
          id: result.ids.entryId,
          question: "What is it doing?",
          answer: BENCH_ANSWER.join(""),
          status: "answered",
          answeredBy: { harness: "codex" },
        },
      ],
    });
  } finally {
    daemon.kill();
    await daemon.exited;
  }
}, 60_000);
