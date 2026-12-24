import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  Actor,
  CommandRejected,
  FeedbackBatch,
  PersonId,
  ShareId,
  ConstellationId,
  ApprovalDecision,
  BackgroundTask,
  Command,
  DomainEvent,
  type HostStreamItem,
  ModelId,
  RequestId,
  Sequence,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
  SubagentId,
  SubagentSource,
  TurnId,
  TurnItem,
  TurnTrigger,
  sessionNeedsYou,
} from "@polaris/protocol";
import { Effect, Exit, Predicate, Schema, Stream } from "effect";
import { Rpc } from "effect/rpc";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { claudeConstellationOptions } from "../harness/claude/constellation.ts";
import { attachConstellation } from "../harness/constellation/attachment.ts";
import { McpBinding } from "../mcp/binding.ts";
import { fakeCommands } from "../mcp/testing.ts";
import { McpTokens } from "../mcp/tokens.ts";
import { ConnectionActor } from "../transport/actor.ts";
import { Engine } from "./Engine.ts";
import { dispatchForClient } from "./rpc.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const parent = SessionId.make("parent-session");

const child = SessionId.make("child-session");

const childModel = ModelId.make("opus");

const requestId = RequestId.make("test-command-approval");

const capabilities = ["session.subagents", "session.polaris-subagents"] as const;

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

const setup = () => {
  const codex = makeFakeDriver("codex");
  const claude = makeFakeDriver("claude");

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [codex, claude],
  });

  return { codex, claude, layer };
};

type Drivers = Pick<ReturnType<typeof setup>, "codex" | "claude">;

const startParent = Effect.fnUntraced(function* ({ codex }: Drivers) {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const { workspaces } = yield* waitFor((m) => m.workspaces.size === 1);
  const workspace = [...workspaces.values()][0]!;
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: parent,
      workspaceId: workspace.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "Check the parser",
      attachments: [],
    })
  );
  yield* waitUntil(() => codex.latest(parent)?.turns.length === 1);

  return codex.latest(parent)!.turns[0]!.turnId;
});

const startChild = Effect.fnUntraced(function* ({ claude }: Drivers) {
  const store = yield* EventStore;
  const record = (yield* store.model).sessions.get(parent)!;
  const parentTurnId = record.turns[0]!.id;

  const session = patchSession(record.session, {
    id: child,
    harness: "claude",
    title: "Check fixtures",
    model: childModel,
    state: "dormant",
    turnCount: 0,
    currentUserTurn: null,
    subagent: { parentSessionId: parent, parentTurnId, name: "fixtures", background: true },
  });

  // D1 supplies spawn admission; exercise the actual Engine from its persisted creation event.
  yield* store.commit({
    commandId: null,
    decide: () => Effect.succeed([DomainEvent.cases.SessionCreated.make({ session })]),
  });
  yield* dispatch(
    Command.cases.SendTurn.make({ sessionId: child, prompt: "Check fixtures", attachments: [] })
  );
  yield* waitUntil(() => claude.latest(child)?.turns.length === 1);

  return claude.latest(child)!;
});

const sendToChild = (prompt: string) => ({
  commandId: cid(),
  command: Command.cases.SendTurn.make({ sessionId: child, prompt, attachments: [] }),
});

test("a user's SendTurn waits for a working private Polaris Subagent's next Turn", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startParent(fixture);
      const harness = yield* startChild(fixture);
      yield* waitFor((m) => m.sessions.get(child)?.session.state === "working");
      const firstTurn = harness.turns[0]!.turnId;
      const prompt = "Include an empty fixture";

      yield* dispatchForClient(engine, new Rpc.ServerClient(1), sendToChild(prompt), true);

      const queued = queueOf((yield* store.model).sessions.get(child)!);
      expect(queued.map((turn) => turn.prompt)).toEqual([prompt]);
      expect(harness.turns.map((turn) => turn.turnId)).toEqual([firstTurn]);

      harness.emit(HarnessEvent.TurnEnded({ turnId: firstTurn, status: "completed", error: null }));
      yield* waitUntil(() => harness.turns.length === 2);
      expect(harness.turns[1]).toMatchObject({ turnId: queued[0]!.id, prompt });
      expect(queueOf((yield* store.model).sessions.get(child)!)).toEqual([]);
    }).pipe(Effect.provide(fixture.layer))
  );
});

test("an explicit Queue retries a refused steer behind a Harness-started Subagent Turn; an ordinary send still merges", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startParent(fixture);
      const harness = yield* startChild(fixture);
      const initial = harness.turns[0]!;
      const task = { id: "fixture-check", kind: "command" } as const;
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({
          tasks: [new BackgroundTask({ ...task, description: "Check fixtures" })],
        }),
        HarnessEvent.TurnEnded({ turnId: initial.turnId, status: "completed", error: null })
      );
      yield* waitFor(
        (m) => m.sessions.get(child)?.session.state === "idle",
        undefined,
        "Subagent waiting on background work"
      );

      const prompt = "Check empty fixtures next";
      const peer = new Rpc.ServerClient(1);

      const refused = yield* Effect.flip(
        dispatchForClient(
          engine,
          peer,
          {
            commandId: cid(),
            command: Command.cases.Steer.make({ sessionId: child, text: prompt }),
          },
          true
        )
      );

      expect(refused).toBeInstanceOf(CommandRejected);
      const autoId = TurnId.make("child-native");
      harness.emit(
        HarnessEvent.TurnStarted({
          turnId: autoId,
          prompt: null,
          trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [task] }),
        }),
        HarnessEvent.BackgroundTasksChanged({ tasks: [] })
      );
      yield* waitFor(
        (m) => m.sessions.get(child)?.turns.at(-1)?.id === autoId,
        undefined,
        "Harness-started Turn"
      );

      const queued = yield* dispatchForClient(
        engine,
        peer,
        {
          commandId: cid(),
          command: Command.cases.SendTurn.make({
            sessionId: child,
            prompt,
            attachments: [],
            queue: true,
          }),
        },
        true
      );

      expect(queued.sequence).not.toBeNull();
      const waiting = queueOf((yield* store.model).sessions.get(child)!);
      expect(waiting.map((turn) => turn.prompt)).toEqual([prompt]);

      const legacy = "Focus the background work on parser tests";
      yield* dispatchForClient(engine, peer, sendToChild(legacy), true);
      yield* waitUntil(() => harness.turns.some((turn) => turn.prompt === legacy));
      expect(harness.turns.slice(1).map(({ turnId, prompt }) => ({ turnId, prompt }))).toEqual([
        { turnId: autoId, prompt: legacy },
      ]);

      harness.emit(HarnessEvent.TurnEnded({ turnId: autoId, status: "completed", error: null }));
      yield* waitUntil(() => harness.turns.some((turn) => turn.turnId === waiting[0]!.id));
      expect(harness.turns.slice(1).map(({ turnId, prompt }) => ({ turnId, prompt }))).toEqual([
        { turnId: autoId, prompt: legacy },
        { turnId: waiting[0]!.id, prompt },
      ]);
      expect(queueOf((yield* store.model).sessions.get(child)!)).toEqual([]);
    }).pipe(Effect.provide(fixture.layer))
  );
});

test("a Teammate's feedback to a working Polaris Subagent is refused, as their message is (ENG-957)", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startParent(fixture);
      yield* startChild(fixture);
      yield* waitFor((m) => m.sessions.get(child)?.session.state === "working");

      const refused = yield* Effect.flip(
        engine.dispatch({
          commandId: cid(),
          command: Command.cases.SendFeedback.make({
            sessionId: child,
            feedback: new FeedbackBatch({ message: "Unrelated input", comments: [] }),
            attachments: [],
          }),
          deviceLabel: "MacBook",
          actor: Actor.cases.Teammate.make({
            shareId: ShareId.make("share-1"),
            personId: PersonId.make("person-1"),
            name: "Ana",
          }),
        })
      );

      expect(refused).toMatchObject({
        reason:
          "Only the user or the parent through subagent send can message this Polaris Subagent.",
      });
      expect(queueOf((yield* store.model).sessions.get(child)!)).toEqual([]);
    }).pipe(Effect.provide(fixture.layer))
  );
});

test("another Agent Session cannot send to a working Polaris Subagent even after upstream admission", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startParent(fixture);
      const harness = yield* startChild(fixture);
      yield* waitFor((m) => m.sessions.get(child)?.session.state === "working");
      const outsider = SessionId.make("another-session");
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: outsider,
          workspaceId: (yield* store.model).sessions.get(parent)!.session.workspaceId,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Separate work",
          attachments: [],
        })
      );

      const peer = new Rpc.ServerClient(1).annotate(ConnectionActor, {
        kind: "agentSession",
        sessionId: outsider,
      });

      const refused = yield* Effect.flip(
        dispatchForClient(engine, peer, sendToChild("Unrelated input"), true)
      );

      expect(refused).toBeInstanceOf(CommandRejected);
      expect(queueOf((yield* store.model).sessions.get(child)!)).toEqual([]);
      expect(harness.turns).toHaveLength(1);
    }).pipe(Effect.provide(fixture.layer))
  );
});

type FeedItem = HostStreamItem | SessionStreamItem;

const snapshot = <A extends FeedItem, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map(([first]) => {
      if (!Predicate.isTagged(first, "Snapshot")) throw new Error("expected a Snapshot");

      return first;
    })
  );

const replay = <A extends FeedItem, E>(stream: Stream.Stream<A, E>) =>
  stream.pipe(
    Stream.takeUntil((item) => Predicate.isTagged(item, "Synchronized")),
    Stream.runCollect
  );

const events = <A extends FeedItem>(items: ReadonlyArray<A>) =>
  items.flatMap((item) => (Predicate.isTagged(item, "Event") ? [item.envelope.event] : []));

const watch = <A extends FeedItem, E>(stream: Stream.Stream<A, E>) =>
  Effect.gen(function* () {
    const items: Array<A> = [];
    yield* stream.pipe(
      Stream.runForEach((item) => Effect.sync(() => void items.push(item))),
      Effect.forkChild
    );
    yield* waitUntil(() => items.some((item) => Predicate.isTagged(item, "Synchronized")));

    return items;
  });

const approvalPayload = (owner: SessionId) => ({
  commandId: cid(),
  command: Command.cases.RespondToApproval.make({
    sessionId: owner,
    requestId,
    decision: ApprovalDecision.cases.Allow.make({ remember: false }),
  }),
});

const parentFeed = (engine: Engine["Service"], afterSequence: Sequence | null = null) =>
  engine.subscribeSession({
    sessionId: parent,
    afterSequence,
    turnLimit: 10,
    capabilities,
    subagents: true,
  });

const askChild = Effect.fnUntraced(function* (fixture: Drivers) {
  const harness = yield* startChild(fixture);
  harness.emit(
    HarnessEvent.ApprovalRequested({
      turnId: harness.turns[0]!.turnId,
      requestId,
      kind: "command",
      title: "Run bun test",
      detail: null,
      options: [],
    })
  );
  yield* waitFor((m) => m.sessions.get(child)?.pending.has(requestId) === true);

  return harness;
});

test("a child owns its Approval while the parent shows and can answer the same request", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startParent(fixture);
      const host = yield* watch(engine.subscribeHost(null, { capabilities }));
      const legacyHost = yield* watch(engine.subscribeHost(null));

      const legacyParentFeed = engine.subscribeSession({
        sessionId: parent,
        afterSequence: null,
        turnLimit: 10,
      });

      const legacyConversation = yield* watch(legacyParentFeed);
      const conversation = yield* watch(parentFeed(engine));
      const cursor = Sequence.make((yield* store.model).sequence);
      const harness = yield* askChild(fixture);

      const opened = {
        id: requestId,
        sessionId: child,
        turnId: harness.turns[0]!.turnId,
        subagent: { sessionId: child, name: "fixtures" },
      };

      yield* waitUntil(() => events(conversation).some(DomainEvent.guards.ApprovalRequested));
      expect(
        events(conversation).find(DomainEvent.guards.ApprovalRequested)?.request
      ).toMatchObject(opened);
      yield* waitUntil(() =>
        host.some((i) => Predicate.isTagged(i, "Event") && i.approvalSessionId === parent)
      );
      const replayed = yield* replay(engine.subscribeHost(cursor, { capabilities }));
      expect(
        replayed.find((i) => Predicate.isTagged(i, "Event") && i.approvalSessionId === parent)
      ).toMatchObject({ envelope: { event: { request: opened } } });
      const listing = yield* snapshot(engine.subscribeHost(null, { capabilities }));

      if (!("sessions" in listing)) throw new Error("expected Host listing");
      expect(listing.sessions.map((s) => s.session.id)).toEqual([parent]);
      const summary = listing.sessions[0]!;
      expect(summary.pendingApprovals[0]).toMatchObject(opened);
      expect(sessionNeedsYou(summary)).toBe(true);

      const legacyListing = yield* snapshot(engine.subscribeHost(null));

      if (!("sessions" in legacyListing)) throw new Error("expected legacy Host listing");
      const legacyOwner = legacyListing.sessions.find((s) => s.pendingApprovals.length > 0)!;
      expect(legacyOwner.session.id).toBe(child);
      expect(legacyOwner.pendingApprovals).toMatchObject([opened]);
      expect(sessionNeedsYou(legacyOwner)).toBe(true);

      const legacyChild = yield* snapshot(
        engine.subscribeSession({ sessionId: child, afterSequence: null, turnLimit: 10 })
      );

      expect(legacyChild.pendingApprovals).toMatchObject([opened]);
      const legacy = yield* snapshot(legacyParentFeed);
      expect(legacy.pendingApprovals).toEqual([]);
      const title = "Check parser fixtures";
      yield* dispatch(Command.cases.RenameSession.make({ sessionId: parent, title }));
      yield* waitUntil(() =>
        events(legacyConversation).some(
          (event) => DomainEvent.guards.SessionRenamed(event) && event.title === title
        )
      );
      expect(events(legacyConversation).filter(DomainEvent.guards.ApprovalRequested)).toEqual([]);

      yield* waitUntil(() => events(legacyHost).some(DomainEvent.guards.ApprovalRequested));
      const legacyReplay = yield* replay(engine.subscribeHost(cursor));

      for (const items of [legacyHost, legacyReplay]) {
        const approval = items.find(
          (i) =>
            Predicate.isTagged(i, "Event") && DomainEvent.guards.ApprovalRequested(i.envelope.event)
        );

        expect(approval).toMatchObject({ envelope: { event: { request: opened } } });
        expect(approval).not.toHaveProperty("approvalSessionId");
        expect(events(items).find(DomainEvent.guards.SessionCreated)?.session.id).toBe(child);
      }

      const restricted = yield* snapshot(
        engine.subscribeSession({
          sessionId: parent,
          afterSequence: null,
          turnLimit: 10,
          includePolarisChildren: false,
          capabilities,
        })
      );

      expect(restricted.pendingApprovals).toEqual([]);
      const restrictedHost = { includePolarisChildren: false };
      const restrictedListing = yield* snapshot(engine.subscribeHost(null, restrictedHost));

      if (!("sessions" in restrictedListing)) throw new Error("expected restricted Host listing");
      expect(restrictedListing.sessions.map(({ session }) => session.id)).toEqual([parent]);
      expect(restrictedListing.sessions[0]?.pendingApprovals).toEqual([]);
      const restrictedReplay = yield* replay(engine.subscribeHost(cursor, restrictedHost));
      expect(events(restrictedReplay).filter(DomainEvent.guards.ApprovalRequested)).toEqual([]);

      const peer = new Rpc.ServerClient(1);

      const wrongOwner = yield* Effect.exit(
        dispatchForClient(engine, peer, approvalPayload(parent), true)
      );

      expect(Exit.isFailure(wrongOwner)).toBe(true);

      const outcomes = yield* Effect.all(
        [
          dispatchForClient(
            engine,
            peer,
            approvalPayload(summary.pendingApprovals[0]!.sessionId),
            true
          ).pipe(Effect.exit),
          dispatchForClient(
            engine,
            new Rpc.ServerClient(2),
            approvalPayload(legacyOwner.session.id),
            true
          ).pipe(Effect.exit),
        ],
        { concurrency: "unbounded" }
      );

      expect(outcomes.filter(Exit.isSuccess)).toHaveLength(1);
      yield* waitUntil(
        () =>
          harness.responses.length === 1 &&
          events(conversation).some(DomainEvent.guards.ApprovalResolved)
      );
      expect(harness.responses.map((r) => r.requestId)).toEqual([requestId]);
      const resumed = yield* replay(parentFeed(engine, cursor));
      expect(events(resumed).filter(DomainEvent.guards.ApprovalResolved)).toHaveLength(1);
      expect((yield* snapshot(parentFeed(engine))).pendingApprovals).toEqual([]);
    }).pipe(Effect.provide(fixture.layer))
  );
});

const parentMcp = Effect.fnUntraced(function* (binding: McpBinding) {
  const attachment = yield* attachConstellation(
    binding,
    "http://127.0.0.1",
    fakeCommands().commands
  );

  const server = claudeConstellationOptions([attachment]).mcpServers?.polaris;

  if (server?.type !== "sdk") throw new Error("Missing parent MCP server");
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "subagent-approval-test", version: "1" });

  return yield* Effect.promise(async () => {
    try {
      await server.instance.connect(serverTransport);
      await client.connect(clientTransport);

      return await client.callTool({
        name: "session_control",
        arguments: {
          verb: "approve",
          sessionId: child,
          requestId,
        },
      });
    } finally {
      await client.close();
      await server.instance.close();
    }
  });
});

test("the committed Approval guard refuses the parent agent even after upstream admission", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      yield* startParent(fixture);
      const harness = yield* askChild(fixture);
      const workspaceId = (yield* store.model).sessions.get(parent)!.session.workspaceId;

      const mcp = yield* parentMcp(
        McpBinding.cases.Plain.make({
          sessionId: parent,
          workspaceId,
          constellationId: ConstellationId.make("no-constellation"),
        })
      ).pipe(Effect.provide(McpTokens.layer(join(tempDir(), "tokens.sqlite"))));

      const result = Schema.decodeUnknownSync(
        Schema.Struct({
          isError: Schema.Literal(true),
          content: Schema.Tuple([
            Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
          ]),
        })
      )(mcp);

      expect(result.content[0].text).toMatch(
        /^E-INPUT: Invalid input for session_control:.*\bverb\b/
      );

      const agent = new Rpc.ServerClient(1).annotate(ConnectionActor, {
        kind: "agentSession",
        sessionId: parent,
      });

      const refused = yield* Effect.flip(
        dispatchForClient(engine, agent, approvalPayload(child), true)
      );

      expect(refused).toBeInstanceOf(CommandRejected);
      expect(refused).toHaveProperty(
        "reason",
        "Only the user can answer a Polaris Subagent's approval."
      );
      expect(harness.responses).toEqual([]);
      expect((yield* store.model).sessions.get(child)?.pending.has(requestId)).toBe(true);
    }).pipe(Effect.provide(fixture.layer))
  );
});

test("the parent roster merges Harness and Polaris rows and reads the child's final report", async () => {
  const fixture = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const store = yield* EventStore;
      const parentTurn = yield* startParent(fixture);
      const conversation = yield* watch(parentFeed(engine));
      const host = yield* watch(engine.subscribeHost(null, { subagents: true, capabilities }));
      const cursor = Sequence.make((yield* store.model).sequence);
      const harnessSubagent = SubagentId.make("harness-subagent");
      fixture.codex.latest(parent)!.emit(
        HarnessEvent.SubagentStarted({
          turnId: parentTurn,
          subagentId: harnessSubagent,
          parentItemId: null,
          title: "Check parser examples",
          agent: "Explore",
          model: "haiku",
          background: true,
        })
      );
      yield* waitFor((m) => m.sessions.get(parent)?.subagents.has(harnessSubagent) === true);
      const harness = yield* startChild(fixture);
      const childTurn = harness.turns[0]!.turnId;

      const started = {
        turnId: parentTurn,
        sessionId: parent,
        title: "Check fixtures",
        model: childModel,
        source: SubagentSource.cases.Polaris.make({
          sessionId: child,
          harness: "claude",
          name: "fixtures",
        }),
        status: "working",
      };

      const hasRow = (items: ReadonlyArray<FeedItem>) =>
        events(items).some(
          (e) =>
            Predicate.isTagged(e, "SubagentStarted") &&
            Predicate.isTagged(e.subagent.source, "Polaris")
        );

      yield* waitUntil(() => hasRow(conversation) && hasRow(host));
      expect(
        events(host)
          .filter(DomainEvent.guards.SessionCreated)
          .map((e) => e.session.id)
      ).not.toContain(child);

      const listing = yield* snapshot(
        engine.subscribeHost(null, { subagents: true, capabilities })
      );

      if (!("sessions" in listing)) throw new Error("expected Host listing");
      expect(listing.sessions[0]?.subagents).toMatchObject([{ id: harnessSubagent }, started]);

      harness.emit(
        HarnessEvent.ItemCompleted({
          turnId: childTurn,
          item: TurnItem.cases.AssistantMessage.make({ id: "interim", text: "Checking…" }),
        }),
        HarnessEvent.ItemCompleted({
          turnId: childTurn,
          item: TurnItem.cases.AssistantMessage.make({
            id: "final",
            text: "Two fixtures were stale.",
          }),
        }),
        HarnessEvent.TurnEnded({ turnId: childTurn, status: "completed", error: null })
      );
      const completed = { ...started, status: "completed", report: "Two fixtures were stale." };
      yield* waitUntil(() =>
        events(conversation).some(
          (e) => Predicate.isTagged(e, "SubagentEnded") && e.subagent.report === completed.report
        )
      );

      const page = yield* engine.readTurnPage({
        sessionId: parent,
        beforeIndex: 1,
        limit: 3,
        subagents: true,
        polarisSubagents: true,
      });

      expect(page.turns[0]?.subagents).toMatchObject([
        { subagent: { id: harnessSubagent } },
        { subagent: completed, items: [] },
      ]);

      const legacyPage = yield* engine.readTurnPage({
        sessionId: parent,
        beforeIndex: 1,
        limit: 3,
        subagents: true,
      });

      expect(legacyPage.turns[0]?.subagents.map(({ subagent }) => subagent.id)).toEqual([
        harnessSubagent,
      ]);
      const resumed = yield* replay(parentFeed(engine, cursor));
      expect(
        events(resumed)
          .filter(DomainEvent.guards.SubagentEnded)
          .map((e) => e.subagent)
      ).toMatchObject([completed]);

      const direct = yield* snapshot(
        engine.subscribeSession({ sessionId: child, afterSequence: null, turnLimit: 1 })
      );

      expect(direct.session.id).toBe(child);
      expect(direct.turns[0]?.items).toContainEqual(
        TurnItem.cases.AssistantMessage.make({ id: "final", text: "Two fixtures were stale." })
      );
    }).pipe(Effect.provide(fixture.layer))
  );
});

test("a finished Polaris row comes back from the log after the Engine restarts", async () => {
  const fixture = setup();

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* startParent(fixture);
      const harness = yield* startChild(fixture);
      const turnId = harness.turns[0]!.turnId;

      harness.emit(
        HarnessEvent.ItemCompleted({
          turnId,
          item: TurnItem.cases.AssistantMessage.make({
            id: "persisted",
            text: "Fixtures now pass.",
          }),
        }),
        HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
      );
      yield* waitFor((m) => m.sessions.get(child)?.turns.at(-1)?.status === "completed");
    }).pipe(Effect.provide(fixture.layer))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* Engine;
      const conversation = yield* snapshot(parentFeed(engine));

      if (!("turns" in conversation)) throw new Error("expected parent conversation");

      expect(conversation.turns[0]?.subagents[0]?.subagent).toMatchObject({
        status: "completed",
        report: "Fixtures now pass.",
        source: { sessionId: child },
      });
    }).pipe(Effect.provide(fixture.layer))
  );
});
