import { expect } from "bun:test";
import { DomainEvent, RequestId, type SessionId, TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { committedEvent } from "../constellation/events.testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import type { FakeHarnessSession } from "./testing.ts";

export const expectRedactedOutput = Effect.fnUntraced(function* (
  harness: FakeHarnessSession,
  sessionId: SessionId,
  secret: string
) {
  const command = yield* committedEvent(
    (event) =>
      DomainEvent.guards.TurnItemCompleted(event) &&
      event.sessionId === sessionId &&
      event.item.id === "cmd-1"
  );

  harness.emit(
    HarnessEvent.ItemCompleted({
      turnId: harness.turns[0]!.turnId,
      item: TurnItem.cases.CommandExecution.make({
        id: "cmd-1",
        startedAt: null,
        command: "cat key",
        cwd: "/",
        output: `${secret}\n`,
        exitCode: 0,
        status: "completed",
      }),
    })
  );
  expect(yield* command).toMatchObject({ item: { output: "[secret]\n" } });
});

export const expectRedactedApproval = Effect.fnUntraced(function* (
  harness: FakeHarnessSession,
  sessionId: SessionId,
  secret: string
) {
  const requestId = RequestId.make("run-command");

  const recorded = yield* committedEvent(
    (event) =>
      DomainEvent.guards.ApprovalRequested(event) &&
      event.request.sessionId === sessionId &&
      event.request.id === requestId
  );

  harness.emit(
    HarnessEvent.ApprovalRequested({
      turnId: harness.turns[0]!.turnId,
      requestId,
      kind: "command",
      title: "Print configuration",
      detail: null,
      commandText: `echo ${secret}`,
      options: [],
    })
  );
  expect(yield* recorded).toMatchObject({
    request: { commandText: "echo [secret]", textExact: false },
  });
});
