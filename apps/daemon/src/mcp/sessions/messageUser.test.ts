import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ApprovalDecision,
  Command,
  ConstellationId,
  DomainEvent,
  SessionStreamItem,
  TurnItem,
  SessionPlacement,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Fiber, type Layer, Predicate, Schema, type Scope, Stream } from "effect";
import { planned } from "../../engine/constellation.testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "../../engine/testing.ts";
import { emptyPlan, planItem } from "../../push/plan.ts";
import { SESSION_ID, event, session, snapshot, synchronized } from "../../push/push.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { McpBinding } from "../binding.ts";
import { fakeCommands } from "../testing.ts";
import { attachNavigatorHooks, constellationTools } from "../tools/index.ts";
import { messageUserHook } from "./messageUser.ts";

type Env = Engine | EventStore;

// The push fixtures' session, so the plan below knows it.
const S = SESSION_ID;

const binding = McpBinding.cases.Navigator.make({
  sessionId: S,
  constellationId: ConstellationId.make("c1"),
  workspaceId: WorkspaceId.make("ws"),
});

const setup = () => {
  const driver = makeFakeDriver("codex");

  return {
    driver,
    layer: engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [driver],
    }),
  };
};

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

const startWorking = Effect.gen(function* () {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const model = yield* waitFor((m) => m.workspaces.size > 0);
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: S,
      workspaceId: [...model.workspaces.values()][0]!.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "watch",
      attachments: [],
    })
  );
  yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");
});

/** The Navigator's `message_user`, wired to the real Engine as `mcpHttp` wires it. */
const messageUser = Effect.gen(function* () {
  const engine = yield* Engine;
  const fake = fakeCommands();
  attachNavigatorHooks(fake.commands, {
    messageUser: messageUserHook(engine.askUser),
  });

  // As over HTTP and in Harnesses: every call reads the catalog afresh.
  return (input: Record<string, typeof Schema.Json.Type>) =>
    Effect.promise(() =>
      constellationTools(binding, fake.commands)
        .find((t) => t.name === "message_user")!
        .call(Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input)))
    );
});

const textOf = (result: { readonly content: ReadonlyArray<{ readonly text: string }> }) =>
  result.content.map((c) => c.text).join("\n");

const sessionEvents = Effect.gen(function* () {
  const store = yield* EventStore;
  const model = yield* store.model;

  return yield* store.readEvents({ after: 0, upTo: model.sequence ?? 0, sessionId: S });
});

describe("message_user", () => {
  test("a decision waits in Needs You, notifies, and returns the user's answer", async () => {
    const { layer, driver } = setup();

    const { result, pending, state, pushed, responses } = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const call = yield* messageUser;

        const fiber = yield* call({
          kind: "decision",
          text: "Ship the beta tonight?",
          options: [{ label: "Ship", description: "Cut it now" }, { label: "Wait" }],
        }).pipe(Effect.forkScoped);

        const model = yield* waitFor((m) => (m.sessions.get(S)?.pending.size ?? 0) > 0);
        const pending = [...model.sessions.get(S)!.pending.values()][0]!;

        const opened = (yield* sessionEvents).find((e) =>
          Predicate.isTagged(e.event, "ApprovalRequested")
        )!;

        // What the phone and desktop push from that event, as `push/plan.ts` plans it.
        const context = { hostId: "h", hostName: "studio", now: 1 };

        const plan = [snapshot(session), synchronized()].reduce(
          (state, item) => planItem(state, item, context).state,
          emptyPlan
        );

        const pushed = planItem(plan, event(opened.event), context).send.map(
          ({ message }) => message
        );

        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: S,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Answer.make({ text: "Ship" }),
          })
        );

        const result = yield* Fiber.join(fiber);
        // Reactors run in commit order: once a later command's has run, the answer's has too.
        yield* dispatch(
          Command.cases.SetPermissionMode.make({ sessionId: S, permissionMode: "auto" })
        );
        yield* waitUntil(() => (driver.latest(S)?.modes.length ?? 0) > 0);

        return {
          result,
          pending,
          state: model.sessions.get(S)?.session.state,
          pushed,
          responses: [...(driver.latest(S)?.responses ?? [])],
        };
      })
    );

    expect(state).toBe("needs-you");
    expect(pending.kind).toBe("question");
    expect(pending.options).toEqual(["Ship", "Wait"]);
    expect(pending.questions?.[0]?.options.map((o) => [o.label, o.description])).toEqual([
      ["Ship", "Cut it now"],
      ["Wait", null],
    ]);
    expect(pushed.map((p) => [p.kind, p.requestId, p.body.includes("Ship the beta")])).toEqual([
      ["needs-you", pending.id, true],
    ]);
    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toContain("The user answered: Ship");
    // Polaris asked, so the answer never reaches the Harness.
    expect(responses).toEqual([]);
  });

  test("an update shows by its tool call and opens or notifies nothing", async () => {
    const { layer } = setup();

    const { result, events, model } = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const call = yield* messageUser;
        const result = yield* call({ kind: "update", text: "A1 landed; A2 is in review." });

        return {
          result,
          events: (yield* sessionEvents).map((e) => e.event._tag),
          model: yield* waitFor(() => true),
        };
      })
    );

    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toContain("Shown to the user.");
    expect(events).not.toContain("SessionNotified");
    expect(events).not.toContain("ApprovalRequested");
    expect(model.sessions.get(S)?.session.state).toBe("working");
  });

  test.each(["update", "decision"] as const)("%s cannot send choices in its text", async (kind) => {
    const { layer } = setup();
    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const call = yield* messageUser;

        const result = yield* call({ kind, text: "1. Cedar\n2. Birch" }).pipe(
          Effect.timeout("1 second")
        );

        expect(result.structuredContent?.findings).toMatchObject([{ code: "E-PROSE-CHOICES" }]);
        expect(
          (yield* sessionEvents).some(({ event }) => DomainEvent.guards.ApprovalRequested(event))
        ).toBe(false);
      })
    );
  });

  test("attached Navigator prose stays inspectable without live reply deltas or a reply preview", async () => {
    const { layer, driver } = setup();
    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const store = yield* EventStore;
        const engine = yield* Engine;
        const graph = planned([]).graph;
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.ConstellationStarted.make({
                constellation: graph,
                constellationId: graph.id,
                revision: graph.revision,
              }),
              DomainEvent.cases.NavigatorAttached.make({
                constellationId: graph.id,
                revision: graph.revision + 1,
                sessionId: S,
              }),
            ]),
        });
        const turnId = (yield* store.model).sessions.get(S)!.turns.at(-1)!.id;
        const seen: Array<SessionStreamItem> = [];
        yield* engine
          .subscribeSession({ sessionId: S, afterSequence: null, turnLimit: null, liveItems: true })
          .pipe(
            Stream.runForEach((item) => Effect.sync(() => void seen.push(item))),
            Effect.forkScoped
          );
        yield* waitUntil(() => seen.some(SessionStreamItem.guards.Synchronized));

        const item = TurnItem.cases.AssistantMessage.make({
          id: "private-reply",
          text: "A) Cedar\nB) Birch",
        });

        driver
          .latest(S)!
          .emit(
            HarnessEvent.ItemDelta({ turnId, itemId: item.id, field: "text", text: item.text }),
            HarnessEvent.ItemUpdated({ turnId, item }),
            HarnessEvent.ItemCompleted({ turnId, item }),
            HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
          );
        yield* waitUntil(() =>
          seen.some(
            (i) =>
              SessionStreamItem.guards.Event(i) && DomainEvent.guards.TurnEnded(i.envelope.event)
          )
        );
        expect(seen.filter(SessionStreamItem.guards.Delta)).toEqual([]);
        expect(
          seen.flatMap((item) => (SessionStreamItem.guards.ItemProgress(item) ? [item.item] : []))
        ).toMatchObject([{ id: item.id, folded: true }]);

        const model = yield* store.model;
        const saved = yield* store.readTurnItems({ turnIds: [turnId], upTo: model.sequence });
        expect(saved.get(turnId)).toMatchObject([{ id: item.id, text: item.text, folded: true }]);
        expect(model.sessions.get(S)?.turns.at(-1)?.replyPreview).toBeNull();
        expect(model.sessions.get(S)?.session.lastReplyPreview).toBeNull();
      })
    );
  });

  test("a dismissed decision says so, and a Turn's end withdraws an open one", async () => {
    const { layer, driver } = setup();

    const [dismissed, ended] = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const call = yield* messageUser;

        const first = yield* call({ kind: "decision", text: "Pause A3?" }).pipe(Effect.forkScoped);

        const model = yield* waitFor((m) => (m.sessions.get(S)?.pending.size ?? 0) > 0);
        const pending = [...model.sessions.get(S)!.pending.values()][0]!;
        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: S,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Deny.make({ reason: "not now" }),
          })
        );
        const dismissed = yield* Fiber.join(first);

        const second = yield* call({ kind: "decision", text: "Retry A4?" }).pipe(Effect.forkScoped);

        yield* waitFor((m) => (m.sessions.get(S)?.pending.size ?? 0) > 0);
        const harness = driver.latest(S)!;
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: harness.turns[0]!.turnId,
            status: "interrupted",
            error: null,
          })
        );

        return [dismissed, yield* Fiber.join(second)] as const;
      })
    );

    expect(textOf(dismissed)).toContain("The user dismissed it: not now");
    expect(textOf(ended)).toContain("The question ended unanswered");
  });

  test("a retried decision with the same requestId waits on the open question (ENG-1236)", async () => {
    const { layer } = setup();

    const { results, opened } = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const call = yield* messageUser;
        const input = { kind: "decision", text: "Ship the beta tonight?", requestId: "q1" };
        const first = yield* call(input).pipe(Effect.forkScoped);
        const model = yield* waitFor((m) => (m.sessions.get(S)?.pending.size ?? 0) > 0);
        const retry = yield* call(input).pipe(Effect.forkScoped);
        const pending = [...model.sessions.get(S)!.pending.values()][0]!;

        yield* Effect.sleep("20 millis");
        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: S,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Answer.make({ text: "Ship" }),
          })
        );

        const results = [yield* Fiber.join(first), yield* Fiber.join(retry)];

        const opened = (yield* sessionEvents).filter((e) =>
          Predicate.isTagged(e.event, "ApprovalRequested")
        ).length;

        return { results, opened };
      })
    );

    expect(opened).toBe(1);
    expect(results.map((result) => textOf(result).split("\n"))).toEqual([
      [
        "The user answered: Ship",
        "Next: Act on the answer: steer the Lead with message_lead if it changes the plan.",
      ],
      [
        "The user answered: Ship",
        "Next: Act on the answer: steer the Lead with message_lead if it changes the plan.",
      ],
    ]);
  });

  test("a retry after the user answered gets that answer and asks nothing (ENG-1236)", async () => {
    const { layer } = setup();

    const { first, retry, opened } = await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const call = yield* messageUser;
        const input = { kind: "decision", text: "Ship the beta tonight?", requestId: "q1" };
        const asking = yield* call(input).pipe(Effect.forkScoped);
        const model = yield* waitFor((m) => (m.sessions.get(S)?.pending.size ?? 0) > 0);
        const pending = [...model.sessions.get(S)!.pending.values()][0]!;

        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: S,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Answer.make({ text: "Ship" }),
          })
        );
        const first = yield* Fiber.join(asking);
        const retry = yield* call(input);

        const opened = (yield* sessionEvents).filter((e) =>
          Predicate.isTagged(e.event, "ApprovalRequested")
        ).length;

        return { first, retry, opened };
      })
    );

    expect(opened).toBe(1);
    expect(textOf(retry)).toBe(textOf(first));
    expect(textOf(retry)).toContain("The user answered: Ship");
  });
});
