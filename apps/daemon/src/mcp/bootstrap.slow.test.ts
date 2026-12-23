import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import {
  Command,
  CommandId,
  DomainEvent,
  HostStreamItem,
  SessionId,
  SessionPlacement,
  SessionStreamItem,
} from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { TEST_USER_KEY } from "../transport/userAccess.testing.ts";
import { withTestDaemon } from "./daemon.testing.ts";

test("a real idle Daemon lazily binds plain Codex and Claude Sessions and starts their Constellations", async () => {
  const home = newTempDir("polaris-bootstrap-", { short: true });

  try {
    await withTestDaemon(home, async (socket) => {
      expect(existsSync(join(home, "mcp.sqlite"))).toBe(false);

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* socketTransport(socket);
            const { client } = yield* connectRpc(transport);

            yield* client.hello({
              clientName: "bootstrap-test",
              clientVersion: "0",
              deviceLabel: "test",
              capabilities: ["constellation"],
              ...TEST_USER_KEY,
            });

            const dispatch = (command: Command) =>
              client.dispatch({ commandId: CommandId.make(randomUUID()), command });

            yield* dispatch(Command.cases.RegisterWorkspace.make({ path: home, name: "Probe" }));

            const host = yield* client
              .subscribeHost({ afterSequence: null })
              .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead);

            const before = Option.getOrThrow(host);
            const workspace = before.workspaces.find((w) => w.name === "Probe")!;

            for (const harness of ["codex", "claude"] as const) {
              const sessionId = SessionId.make(randomUUID());

              yield* dispatch(
                Command.cases.StartSession.make({
                  sessionId,
                  workspaceId: workspace.id,
                  harness,
                  placement: SessionPlacement.cases.InPlace.make({}),
                  permissionMode: "supervised",
                  model: null,
                  effort: null,
                  prompt: "create a test constellation",
                  attachments: [],
                })
              );

              // Replay from before StartSession even if this session is already Idle.
              const completed = yield* client
                .subscribeHost({ afterSequence: before.sequence })
                .pipe(
                  Stream.filter(
                    (item) =>
                      HostStreamItem.guards.Event(item) &&
                      DomainEvent.guards.SessionStateChanged(item.envelope.event) &&
                      item.envelope.event.sessionId === sessionId &&
                      item.envelope.event.state === "idle"
                  ),
                  Stream.runHead
                );

              Option.getOrThrow(completed);

              const snapshot = yield* client
                .subscribeSession({ sessionId, afterSequence: null, turnLimit: null })
                .pipe(Stream.filter(SessionStreamItem.guards.Snapshot), Stream.runHead);

              const session = Option.getOrThrow(snapshot);
              const items = session.turns.flatMap((turn) => turn.items);
              expect(items).toHaveLength(1);
              expect(items[0]).toMatchObject({
                name: "mcp__polaris__plan",
                status: "completed",
                input: {
                  start: { name: "Test constellation" },
                  operations: [],
                },
              });

              const updated = yield* client
                .subscribeHost({ afterSequence: null })
                .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead);

              expect(
                Option.getOrThrow(updated).constellations?.some(
                  (graph) => graph.leadSessionId === sessionId
                )
              ).toBe(true);
            }
          })
        ).pipe(Effect.timeout("15 seconds"))
      );

      expect(existsSync(join(home, "mcp.sqlite"))).toBe(true);
    });
  } finally {
    removeTempDir(home);
  }
}, 60_000);
