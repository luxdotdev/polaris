import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ApprovalDecision,
  Command,
  CommandId,
  ConstellationId,
  DomainEvent,
  SessionStreamItem,
  TurnItem,
  SessionPlacement,
  WorkspaceId,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, type Layer, Schema, type Scope, Stream } from "effect";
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
} from "../../engine/testing.ts";
import { emptyPlan, planItem } from "../../push/plan.ts";
import { SESSION_ID, event, session, snapshot, synchronized } from "../../push/push.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { McpBinding } from "../binding.ts";
import { fakeCommands } from "../testing.ts";
import { CallCommandId, CallIdempotency, idempotency } from "../tools/idempotency.ts";
import { attachNavigatorHooks, constellationTools } from "../tools/index.ts";
import { type AskUser, messageUserHook } from "./messageUser.ts";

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
  const modeApplied = Deferred.makeUnsafe<void>();

  const observedDriver = {
    ...driver,
    driver: {
      ...driver.driver,
      open: (...args: Parameters<typeof driver.driver.open>) =>
        driver.driver.open(...args).pipe(
          Effect.map((harness) => ({
            ...harness,
            setPermissionMode: (mode: Parameters<typeof harness.setPermissionMode>[0]) =>
              harness
                .setPermissionMode(mode)
                .pipe(
                  Effect.tap(() =>
                    mode === "auto" ? Deferred.succeed(modeApplied, undefined) : Effect.void
                  )
                ),
          }))
        ),
    },
  };

  return {
    driver,
    modeApplied,
    layer: engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [observedDriver],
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
const catalogCall = (askUser: AskUser) => {
  const fake = fakeCommands();
  attachNavigatorHooks(fake.commands, {
    messageUser: messageUserHook(askUser),
  });

  // As over HTTP and in Harnesses: every call reads the catalog afresh.
  return (input: Record<string, typeof Schema.Json.Type>) =>
    Effect.promise(() =>
      constellationTools(binding, fake.commands)
        .find((t) => t.name === "message_user")!
        .call(Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input)))
    );
};

const messageUser = Effect.map(Engine, (engine) => catalogCall(engine.askUser));

const textOf = (result: { readonly content: ReadonlyArray<{ readonly text: string }> }) =>
  result.content.map((c) => c.text).join("\n");

const sessionEvents = Effect.gen(function* () {
  const store = yield* EventStore;
  const model = yield* store.model;

  return yield* store.readEvents({ after: 0, upTo: model.sequence ?? 0, sessionId: S });
});

const question = Effect.fnUntraced(function* (text: string) {
  const model = yield* waitFor((m) =>
    [...(m.sessions.get(S)?.pending.values() ?? [])].some((request) => request.detail === text)
  );

  const pending = [...model.sessions.get(S)!.pending.values()].find((r) => r.detail === text)!;

  return { model, pending };
});

describe("message_user", () => {
  test("a decision waits in Needs You, notifies, and returns the user's answer", async () => {
    const { layer, driver, modeApplied } = setup();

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

        const { model, pending } = yield* question("Ship the beta tonight?");

        const opened = (yield* sessionEvents).find(
          (e) => DomainEvent.guards.ApprovalRequested(e.event) && e.event.request.id === pending.id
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
        yield* Deferred.await(modeApplied);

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
          model: yield* (yield* EventStore).model,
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
    const call = catalogCall(() => Effect.die("invalid prose reached askUser"));
    const result = await Effect.runPromise(call({ kind, text: "1. Cedar\n2. Birch" }));
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.findings).toMatchObject([{ code: "E-PROSE-CHOICES" }]);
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
        const ready = yield* Deferred.make<void>();
        const ended = yield* Deferred.make<void>();
        yield* engine
          .subscribeSession({ sessionId: S, afterSequence: null, turnLimit: null, liveItems: true })
          .pipe(
            Stream.runForEach((item) => {
              seen.push(item);

              if (SessionStreamItem.guards.Synchronized(item))
                return Deferred.succeed(ready, undefined);

              if (
                SessionStreamItem.guards.Event(item) &&
                DomainEvent.guards.TurnEnded(item.envelope.event) &&
                item.envelope.event.turn.id === turnId
              )
                return Deferred.succeed(ended, undefined);

              return Effect.void;
            }),
            Effect.forkScoped
          );
        yield* Deferred.await(ready);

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
        yield* Deferred.await(ended);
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

        const { pending } = yield* question("Pause A3?");
        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: S,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Deny.make({ reason: "not now" }),
          })
        );
        const dismissed = yield* Fiber.join(first);

        const second = yield* call({ kind: "decision", text: "Retry A4?" }).pipe(Effect.forkScoped);

        const { pending: secondQuestion } = yield* question("Retry A4?");
        const harness = driver.latest(S)!;
        harness.emit(
          HarnessEvent.TurnEnded({
            turnId: secondQuestion.turnId,
            status: "interrupted",
            error: null,
          })
        );

        const ended = yield* Fiber.join(second);

        const withdrawn = (yield* sessionEvents).flatMap(({ event }) =>
          DomainEvent.guards.ApprovalWithdrawn(event) ? [event.requestId] : []
        );

        expect(withdrawn).toEqual([secondQuestion.id]);

        return [dismissed, ended] as const;
      })
    );

    expect(textOf(dismissed)).toContain("The user dismissed it: not now");
    expect(textOf(ended)).toContain("The question ended unanswered");
  });

  test("a retried decision with the same requestId waits on the open question (ENG-1236)", async () => {
    const { layer } = setup();

    await run(
      layer,
      Effect.gen(function* () {
        yield* startWorking;
        const engine = yield* Engine;
        const input = { kind: "decision", text: "Ship the beta tonight?" } as const;
        let asks = 0;

        const hook = messageUserHook((id, request) =>
          Effect.sync(() => asks++).pipe(Effect.andThen(engine.askUser(id, request)))
        );

        const call = hook(input, {
          binding,
          submit: () => Effect.die("message_user should not submit a Constellation command"),
          attempt: () => Effect.die("message_user should not resolve an Attempt"),
        }).pipe(
          Effect.provideService(CallCommandId, CommandId.make("test-question-q1")),
          Effect.provideService(
            CallIdempotency,
            idempotency(() => 0)
          )
        );

        const first = yield* Effect.forkScoped(call, { startImmediately: true });
        const { pending } = yield* question(input.text);
        // The hook enters single-flight synchronously; the immediate child reaches the live wait.
        const retry = yield* Effect.forkScoped(call, { startImmediately: true });
        expect(first.pollUnsafe()).toBeUndefined();
        expect(retry.pollUnsafe()).toBeUndefined();
        expect(asks).toBe(1);
        yield* dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: S,
            requestId: pending.id,
            decision: ApprovalDecision.cases.Answer.make({ text: "Ship" }),
          })
        );
        expect((yield* Fiber.join(first)).summary).toBe("The user answered: Ship");
        expect((yield* Fiber.join(retry)).summary).toBe("The user answered: Ship");
        expect(asks).toBe(1);
      })
    );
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
        const { pending } = yield* question(input.text);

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
          DomainEvent.guards.ApprovalRequested(e.event)
        ).length;

        return { first, retry, opened };
      })
    );

    expect(opened).toBe(1);
    expect(textOf(retry)).toBe(textOf(first));
    expect(textOf(retry)).toContain("The user answered: Ship");
  });
});
