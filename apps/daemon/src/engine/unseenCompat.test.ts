import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectRpcWith, socketTransport } from "@polaris/client";
import {
  DaemonRpcs,
  Command,
  HostStreamItem,
  Sequence,
  SessionId,
  SessionPlacement,
  SessionSummary,
  Starter,
  TurnId,
} from "@polaris/protocol";
import { Effect, Predicate, Stream } from "effect";
import { session } from "../push/push.testing.ts";
import { patchSession } from "../store/patch.ts";
import { startServer } from "../transport/server.ts";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { actorHostItemsFor } from "./actorCompat.ts";
import { hostItemsFor } from "./limitedCompat.ts";
import { planHostItemsFor } from "./planCompat.ts";
import { EngineRpcHandlers } from "./rpc.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const SINCE = "2026-12-08T10:00:00.000Z";

const agent = { clientId: "https://claude.test/oauth/client.json", name: "Claude" };

const snapshotOf = (summary: SessionSummary) =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(7),
    workspaces: [],
    worktrees: [],
    sessions: [summary],
  });

const summaryOf = (item: HostStreamItem) => {
  if (!Predicate.isTagged(item, "Snapshot")) throw new Error("expected a snapshot");

  return item.sessions[0]!;
};

test.each([
  {
    mapper: "limited",
    rewrite: hostItemsFor(["session.unseen"]),
    of: patchSession(session, { state: "limited" }),
  },
  {
    mapper: "actor",
    rewrite: actorHostItemsFor(["session.unseen"]),
    of: patchSession(session, { starter: Starter.cases.RemoteAgent.make(agent) }),
  },
  {
    mapper: "plan",
    rewrite: planHostItemsFor(["session.unseen"]),
    of: patchSession(session, { permissionMode: "plan" }),
  },
])("the $mapper rewrite keeps a session's unseenSince and latest Turn", ({ rewrite, of }) => {
  if (rewrite === null) throw new Error("expected a rewrite for this Client");

  const summary = new SessionSummary({
    session: of,
    pendingApprovals: [],
    lastTurnPreview: "Done",
    subagents: [],
    unseenSince: SINCE,
    latestTurnId: TurnId.make("t7"),
  });

  const rewritten = summaryOf(rewrite(snapshotOf(summary)));

  // The rewrite did run: it replaced the session it is there to translate.
  expect(rewritten.session).not.toBe(of);
  expect(rewritten.unseenSince).toBe(SINCE);
  expect(rewritten.latestTurnId).toBe(TurnId.make("t7"));
  expect(rewritten.lastTurnPreview).toBe("Done");
});

test("a Client that announced only session.unseen reads unseenSince through subscribeHost", async () => {
  const root = tempDir();
  const sessionId = SessionId.make("s-unseen-rpc");

  const engine = engineLayer({
    filename: join(root, "state.sqlite"),
    fakes: makeFakes(),
    drivers: [makeFakeDriver("claude", { onTurn: completesTurns("c-unseen-rpc") })],
  });

  const summary = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* startServer({
          root,
          socketPath: join(root, "d.sock"),
          lockPath: join(root, "d.lock"),
          handlers: EngineRpcHandlers,
        });

        const { client } = yield* Effect.flatMap(socketTransport(server.socketPath), (t) =>
          connectRpcWith(DaemonRpcs, t)
        );

        yield* client.hello({
          clientName: "sdk",
          clientVersion: "0",
          deviceLabel: "test",
          capabilities: ["session.unseen"],
          ...TEST_USER_KEY,
        });

        const repo = fakeRepo();
        yield* client.dispatch({
          commandId: cid(),
          command: Command.cases.RegisterWorkspace.make({ path: repo, name: null }),
        });
        const registered = yield* waitFor((m) => m.workspaces.size > 0);
        yield* client.dispatch({
          commandId: cid(),
          command: Command.cases.StartSession.make({
            sessionId,
            workspaceId: [...registered.workspaces.values()][0]!.id,
            harness: "claude",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "Tidy the README",
            attachments: [],
          }),
        });
        const idle = yield* waitFor((m) => m.sessions.get(sessionId)?.unseenSince !== undefined);

        const items = yield* client
          .subscribeHost({ afterSequence: null })
          .pipe(Stream.take(1), Stream.runCollect);

        const found = summaryOf(items[0]!);

        return { found, since: idle.sessions.get(sessionId)!.unseenSince };
      })
    ).pipe(Effect.provide(engine))
  );

  expect(summary.found.unseenSince).toBe(summary.since);
});
