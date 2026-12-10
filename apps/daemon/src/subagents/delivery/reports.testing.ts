import { expect } from "bun:test";
import { join } from "node:path";
import {
  type AgentSession,
  Command,
  DomainEvent,
  ModelId,
  SessionId,
  SessionPlacement,
  type SessionSubagent,
  type Turn,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect, type Schema } from "effect";
import { newTurn } from "../../constellation/delivery/turns.ts";
import { Engine } from "../../engine/Engine.ts";
import { endTurn, stateChanged } from "../../engine/session.events.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type Fakes,
  tempDir,
  waitFor,
  waitUntil,
  type FakeDriver,
} from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/patch.ts";

export const PARENT = SessionId.make("reports-parent");

export const PARENT_PROMPT = "parent working";

export const STARTED_AT = "2026-12-10T00:00:00.000Z";

const ENDED_AT = "2026-12-10T00:04:00.000Z";

export const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid("report"), command, deviceLabel: "Test device" })
  );

export const startParent = Effect.fnUntraced(function* (driver: FakeDriver) {
  const start = yield* dispatch(
    Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null })
  );

  expect(start).not.toBeNull();
  const model = yield* waitFor((m) => m.workspaces.size > 0);
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: PARENT,
      workspaceId: [...model.workspaces.keys()][0]!,
      harness: driver.driver.kind,
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: PARENT_PROMPT,
      attachments: [],
    })
  );
  yield* waitUntil(() => driver.latest(PARENT)?.turns.length === 1);
  const begun = yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "working");

  return begun.sessions.get(PARENT)!;
});

export const childEvents = (
  parent: AgentSession,
  parentTurn: Turn,
  name: string,
  background: boolean
) => {
  const id = SessionId.make(`reports-${name}`);

  const link: SessionSubagent = {
    parentSessionId: parent.id,
    parentTurnId: parentTurn.id,
    background,
    name,
  };

  const session = patchSession(parent, {
    id,
    title: name,
    harness: "antigravity",
    subagent: link,
    state: "starting",
    model: ModelId.make("gemini-4-neon"),
    turnCount: 0,
    currentUserTurn: null,
    lastReplyPreview: null,
  });

  const turn = newTurn(session, "help the parent", STARTED_AT);

  return {
    id,
    turn,
    name,
    events: [
      DomainEvent.cases.SessionCreated.make({ session }),
      DomainEvent.cases.TurnStarted.make({ turn }),
    ],
  };
};

export const launchChild = Effect.fnUntraced(function* (
  child: ReturnType<typeof childEvents>,
  driver: FakeDriver
) {
  const store = yield* EventStore;
  const engine = yield* Engine;
  yield* store.commit({ commandId: null, decide: () => Effect.succeed(child.events) });
  yield* engine.runCommittedTurn(child.turn, child.turn.prompt, "new-turn");
  yield* waitUntil(() => driver.latest(child.id)?.turns.length === 1);
});

export const finish = (
  driver: FakeDriver,
  id: SessionId,
  turn: Turn["id"],
  status: "completed" | "failed" | "interrupted" = "completed",
  error: string | null = null
) =>
  Effect.sync(() =>
    driver.latest(id)!.emit(HarnessEvent.TurnEnded({ turnId: turn, status, error }))
  );

export const respond = (
  driver: FakeDriver,
  child: ReturnType<typeof childEvents>,
  messages: ReadonlyArray<TurnItem>
) =>
  Effect.sync(() =>
    driver
      .latest(child.id)!
      .emit(...messages.map((item) => HarnessEvent.ItemCompleted({ turnId: child.turn.id, item })))
  );

export const assistant = (text: string, id = "reply") =>
  TurnItem.cases.AssistantMessage.make({ id, text });

export const recordToolResult = (driver: FakeDriver, turnId: Turn["id"], output: Schema.Json) => {
  const identity =
    driver.driver.kind === "antigravity"
      ? { name: "mcp_polaris_subagent", kind: "other" as const }
      : {
          name: "polaris.subagent",
          kind: "mcp" as const,
          mcp: { server: "polaris", tool: "subagent" },
        };

  return Effect.sync(() =>
    driver.latest(PARENT)!.emit(
      HarnessEvent.ItemCompleted({
        turnId,
        item: TurnItem.cases.ToolCall.make({
          ...identity,
          id: "foreground-tool",
          input: { background: false },
          output,
          status: "completed",
        }),
      })
    )
  );
};

export const reportTurn = (index = 1) =>
  Effect.map(
    waitFor(
      (m) => TurnTrigger.guards.SubagentsReported(m.sessions.get(PARENT)?.turns[index]?.trigger),
      2000,
      "Polaris report Turn"
    ),
    (model) => model.sessions.get(PARENT)!.turns[index]!
  );

export const expectReferences = (
  turn: Turn,
  children: ReadonlyArray<ReturnType<typeof childEvents>>
) => {
  const trigger = turn.trigger;

  if (!TurnTrigger.guards.SubagentsReported(trigger))
    throw new Error("Expected a Polaris Subagent report Turn");
  expect(trigger.reports.slice()).toEqual(
    children.map(({ id, name, turn }) => ({ sessionId: id, name, turnId: turn.id }))
  );
};

export const testLayerFor =
  (fakes: () => Fakes) =>
  (
    drivers: ReadonlyArray<FakeDriver>,
    filename = join(tempDir(), "state.sqlite"),
    wrapStore?: (store: EventStore["Service"]) => EventStore["Service"]
  ) => {
    const options = { filename, fakes: fakes(), drivers };

    return wrapStore === undefined ? engineLayer(options) : engineLayer({ ...options, wrapStore });
  };

export const projectEnded = Effect.fnUntraced(function* (
  children: ReadonlyArray<ReturnType<typeof childEvents>>,
  prose: (i: number) => string
) {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed(
        children.flatMap((child, i) => [
          ...child.events,
          DomainEvent.cases.TurnItemCompleted.make({
            sessionId: child.id,
            turnId: child.turn.id,
            subagentId: null,
            item: assistant(prose(i)),
          }),
          endTurn(child.turn, "completed", ENDED_AT),
          stateChanged(child.id, "idle"),
        ])
      ),
  });
});
