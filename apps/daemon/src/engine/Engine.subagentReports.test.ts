import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type AgentSession,
  Command,
  DomainEvent,
  ModelId,
  PersonId,
  SessionId,
  SessionPlacement,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  type SessionSubagent,
  type Turn,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect, Fiber, Predicate, Stream } from "effect";
import { newTurn } from "../constellation/delivery/turns.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { sessionTools } from "../mcp/sessions/index.ts";
import { readHistoryTool } from "../mcp/tools/history.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { awaitForegroundReports } from "../subagents/delivery/index.ts";
import { Engine } from "./Engine.ts";
import { endTurn, stateChanged } from "./session.events.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
  type FakeDriver,
} from "./testing.ts";

const PARENT = SessionId.make("reports-parent");

const PARENT_PROMPT = "parent working";

const STARTED_AT = "2026-12-10T00:00:00.000Z";

const ENDED_AT = "2026-12-10T00:04:00.000Z";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid("report"), command, deviceLabel: "Test device" })
  );

const startParent = Effect.fnUntraced(function* (driver: FakeDriver) {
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

const childEvents = (parent: AgentSession, parentTurn: Turn, name: string, background: boolean) => {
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

const launchChild = Effect.fnUntraced(function* (
  child: ReturnType<typeof childEvents>,
  driver: FakeDriver
) {
  const store = yield* EventStore;
  const engine = yield* Engine;
  yield* store.commit({ commandId: null, decide: () => Effect.succeed(child.events) });
  yield* engine.runCommittedTurn(child.turn, child.turn.prompt, "new-turn");
  yield* waitUntil(() => driver.latest(child.id)?.turns.length === 1);
});

const finish = (
  driver: FakeDriver,
  id: SessionId,
  turn: Turn["id"],
  status: "completed" | "failed" | "interrupted" = "completed",
  error: string | null = null
) =>
  Effect.sync(() =>
    driver.latest(id)!.emit(HarnessEvent.TurnEnded({ turnId: turn, status, error }))
  );

const respond = (
  driver: FakeDriver,
  child: ReturnType<typeof childEvents>,
  messages: ReadonlyArray<TurnItem>
) =>
  Effect.sync(() =>
    driver
      .latest(child.id)!
      .emit(...messages.map((item) => HarnessEvent.ItemCompleted({ turnId: child.turn.id, item })))
  );

const assistant = (text: string, id = "reply") =>
  TurnItem.cases.AssistantMessage.make({ id, text });

const reportTurn = (index = 1) =>
  Effect.map(
    waitFor(
      (m) => TurnTrigger.guards.SubagentsReported(m.sessions.get(PARENT)?.turns[index]?.trigger),
      2000,
      "Polaris report Turn"
    ),
    (model) => model.sessions.get(PARENT)!.turns[index]!
  );

const expectReferences = (turn: Turn, children: ReadonlyArray<ReturnType<typeof childEvents>>) => {
  const trigger = turn.trigger;

  if (!TurnTrigger.guards.SubagentsReported(trigger))
    throw new Error("Expected a Polaris Subagent report Turn");
  expect(trigger.reports.slice()).toEqual(
    children.map(({ id, name, turn }) => ({ sessionId: id, name, turnId: turn.id }))
  );
};

const testLayer = (
  drivers: ReadonlyArray<FakeDriver>,
  filename = join(tempDir(), "state.sqlite")
) => engineLayer({ filename, fakes: makeFakes(), drivers });

describe.each([
  ["claude", true],
  ["codex", true],
  ["antigravity", false],
] as const)("%s parent", (harness, steer) => {
  test("uses one new Turn at the parent boundary, never a steer", async () => {
    const parentDriver = makeFakeDriver(harness, { steer });
    const childDriver = harness === "antigravity" ? parentDriver : makeFakeDriver("antigravity");
    const drivers = childDriver === parentDriver ? [parentDriver] : [parentDriver, childDriver];

    await Effect.runPromise(
      Effect.gen(function* () {
        const parent = yield* startParent(parentDriver);
        const neon = childEvents(parent.session, parent.turns[0]!, "neon", true);
        const second = childEvents(parent.session, parent.turns[0]!, "neon-2", true);
        yield* launchChild(neon, childDriver);
        yield* launchChild(second, childDriver);

        const guidance = TurnItem.cases.UserMessage.make({
          id: "steer",
          text: "Focus on validation",
          startedAt: STARTED_AT,
        });

        yield* respond(childDriver, neon, [
          assistant("A progress message", "progress"),
          guidance,
          assistant("Final finding"),
        ]);
        yield* finish(childDriver, neon.id, neon.turn.id);
        yield* waitFor((m) => m.sessions.get(neon.id)?.turns[0]?.status === "completed");
        yield* finish(
          childDriver,
          second.id,
          second.turn.id,
          "failed",
          "Probe rejected\nCheck the configuration"
        );

        const working = yield* waitFor(
          (m) => m.sessions.get(second.id)?.turns[0]?.status === "failed"
        );

        expect(working.sessions.get(PARENT)?.turns.map(({ prompt }) => prompt)).toEqual([
          PARENT_PROMPT,
        ]);
        expect(parentDriver.latest(PARENT)?.steers).toEqual([]);

        yield* finish(parentDriver, PARENT, parent.turns[0]!.id);
        const report = yield* reportTurn();
        yield* waitUntil(() => parentDriver.latest(PARENT)?.turns.length === 2);
        expectReferences(report, [neon, second]);
        expect(report.prompt).toStartWith("neon (Gemini 4 Neon, Antigravity) finished in ");
        expect(report.prompt).toContain("Final finding");
        expect(report.prompt).not.toContain("A progress message");
        expect(report.prompt).toContain("The user sent neon:\nFocus on validation");
        expect(report.prompt).toContain("neon-2 failed: Probe rejected Check the configuration");
        expect(parentDriver.latest(PARENT)?.turns[1]?.prompt).toBe(report.prompt);
        expect(parentDriver.latest(PARENT)?.steers).toEqual([]);
      }).pipe(Effect.provide(testLayer(drivers)))
    );
  });
});

const projectEnded = Effect.fnUntraced(function* (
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

test("holds the batch to 32 reports and leaves the next receipt for another Turn", async () => {
  const driver = makeFakeDriver("codex");
  await Effect.runPromise(
    Effect.gen(function* () {
      const parent = yield* startParent(driver);

      const children = Array.from({ length: 33 }, (_, i) =>
        childEvents(parent.session, parent.turns[0]!, `c${i}`, true)
      );

      yield* projectEnded(children, (i) => `Report ${i}`);
      yield* finish(driver, PARENT, parent.turns[0]!.id);
      const first = yield* reportTurn();
      expectReferences(first, children.slice(0, 32));
      expect(first.prompt).not.toContain("Report 32");
      yield* waitUntil(() => driver.latest(PARENT)?.turns.length === 2);
      yield* finish(driver, PARENT, first.id);
      const second = yield* reportTurn(2);
      expectReferences(second, children.slice(32));
      expect(second.prompt).toContain("Report 32");

      const engine = yield* Engine;

      const [snapshot] = yield* engine.subscribeHost(null).pipe(Stream.take(1), Stream.runCollect);

      if (!Predicate.isTagged(snapshot, "Snapshot")) throw new Error("Expected a Host snapshot");
      const summary = snapshot.sessions.find(({ session }) => session.id === PARENT);

      expect(summary?.lastTurnPreview).toBe(PARENT_PROMPT);
    }).pipe(Effect.provide(testLayer([driver])))
  );
});

test("shortens a long report with a history pointer and holds the overflow prefix", async () => {
  const driver = makeFakeDriver("codex");
  await Effect.runPromise(
    Effect.gen(function* () {
      const parent = yield* startParent(driver);

      const children = ["neon", "neon-2", "neon-3", "neon-4"].map((name) =>
        childEvents(parent.session, parent.turns[0]!, name, true)
      );

      yield* projectEnded(children, (i) =>
        i === 3 ? "short" : "f".repeat(30_000) + "cut this tail"
      );
      yield* finish(driver, PARENT, parent.turns[0]!.id);
      const first = yield* reportTurn();
      expectReferences(first, children.slice(0, 2));
      expect(first.prompt).toStartWith("neon (Gemini 4 Neon, Antigravity) finished in 4m:");
      expect(first.prompt.split("\n\nneon-2")[0]?.length).toBeLessThanOrEqual(16_000);
      expect(first.prompt.length).toBeLessThanOrEqual(32_000);
      const firstReport = first.prompt.split("\n\nneon-2")[0]!;
      const offset = Number(firstReport.match(/replyOffset: (\d+)/)?.[1]);
      expect(offset).toBeGreaterThan(14_000);
      expect(firstReport).toContain(
        `read_history { session: "${children[0]!.id}", turn: "${children[0]!.turn.id}", replyOffset: ${offset} }`
      );
      expect(first.prompt).not.toContain("cut this tail");
      const store = yield* EventStore;
      const history = readHistoryTool(PARENT, sessionTools(store));

      const page = yield* Effect.promise(() =>
        history.call({ session: children[0]!.id, turn: children[0]!.turn.id, replyOffset: offset })
      );

      const part = page.content[0];
      const pageText = part?.type === "text" ? part.text : "";

      expect(page.isError).not.toBe(true);
      expect(pageText).toContain(`characters ${offset + 1}`);
      expect(pageText).toContain("cut this tail");
      yield* waitUntil(() => driver.latest(PARENT)?.turns.length === 2);
      yield* finish(driver, PARENT, first.id);
      const second = yield* reportTurn(2);
      expectReferences(second, children.slice(2));
      expect(second.prompt).toContain("short");
      expect(second.prompt.length).toBeLessThanOrEqual(32_000);
    }).pipe(Effect.provide(testLayer([driver])))
  );
});

test("a foreground call blocks, then returns the report without adding a parent Turn", async () => {
  const driver = makeFakeDriver("antigravity");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const parent = yield* startParent(driver);
        const child = childEvents(parent.session, parent.turns[0]!, "neon", false);
        yield* launchChild(child, driver);
        const store = yield* EventStore;
        const baseline = yield* store.subscriberCount;

        const call = yield* awaitForegroundReports(PARENT, [
          { sessionId: child.id, name: child.name },
        ]).pipe(Effect.forkScoped);

        yield* store.subscriberCount.pipe(Effect.repeat({ until: (count) => count > baseline }));
        expect(call.pollUnsafe()).toBeUndefined();
        yield* respond(driver, child, [assistant("Foreground answer")]);
        yield* finish(driver, child.id, child.turn.id);
        const result = yield* Fiber.join(call);
        expect(result).toStartWith("Finished: neon.");
        expect(result).toContain("Foreground answer");
        yield* finish(driver, PARENT, parent.turns[0]!.id);
        yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "idle");
        expect(yield* store.subagentReports.pending(PARENT)).toEqual([]);
        expect(driver.latest(PARENT)?.turns.map(({ prompt }) => prompt)).toEqual([PARENT_PROMPT]);
      })
    ).pipe(Effect.provide(testLayer([driver])))
  );
});

test("foreground timeout returns the ready report and hands off only the still-running child", async () => {
  const driver = makeFakeDriver("antigravity");
  await Effect.runPromise(
    Effect.gen(function* () {
      const parent = yield* startParent(driver);
      const done = childEvents(parent.session, parent.turns[0]!, "done", false);
      const late = childEvents(parent.session, parent.turns[0]!, "late", false);
      yield* projectEnded([done], () => "Ready immediately");
      yield* launchChild(late, driver);
      const children = [done, late].map(({ id, name }) => ({ sessionId: id, name }));
      const text = yield* awaitForegroundReports(PARENT, children, 20);
      expect(text).toStartWith("Still running after 45 minutes: late.");
      expect(text).toContain("Ready immediately");
      expect(text).toEndWith("The remaining reports will arrive after this Turn ends.");
      yield* finish(driver, late.id, late.turn.id, "interrupted");
      yield* waitFor((m) => m.sessions.get(late.id)?.turns[0]?.status === "interrupted");
      yield* finish(driver, PARENT, parent.turns[0]!.id);
      const report = yield* reportTurn();
      expectReferences(report, [late]);
      expect(report.prompt).toContain("late stopped: the Turn was interrupted");
      expect(report.prompt).not.toContain("Ready immediately");
    }).pipe(Effect.provide(testLayer([driver])))
  );
});

test("a shared parent gets no private reply from either delivery path", async () => {
  const driver = makeFakeDriver("antigravity");
  await Effect.runPromise(
    Effect.gen(function* () {
      const parent = yield* startParent(driver);
      const foreground = childEvents(parent.session, parent.turns[0]!, "foreground", false);
      const background = childEvents(parent.session, parent.turns[0]!, "background", true);
      const privateText = "Private note from the Subagent";
      yield* projectEnded([foreground, background], () => privateText);
      const { memoryPrivacy } = yield* EventStore;
      const target = ShareTarget.cases.Session.make({ sessionId: PARENT });

      const share = new Share({
        id: ShareId.make("report-parent-share"),
        target,
        issuer: "https://example.test",
        person: new SharePerson({
          id: PersonId.make("guest"),
          login: "guest",
          name: "Guest",
          avatarUrl: null,
          commitEmail: null,
        }),
        role: "commenter",
        grant: ["read", "comment"],
        createdAt: STARTED_AT,
        expiresAt: "2099-01-01T00:00:00.000Z",
        revokedAt: null,
      });

      memoryPrivacy.bindShares(Effect.succeed([share]));
      yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(foreground.id));
      yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(background.id));

      const response = yield* awaitForegroundReports(PARENT, [
        { sessionId: foreground.id, name: foreground.name },
      ]);

      expect(response).toContain("Private subagent details were withheld.");
      expect(response).not.toContain(privateText);
      yield* finish(driver, PARENT, parent.turns[0]!.id);
      const report = yield* reportTurn();
      expectReferences(report, [background]);
      expect(report.prompt).toContain("Private subagent details were withheld.");
      expect(report.prompt).not.toContain(privateText);
    }).pipe(Effect.provide(testLayer([driver])))
  );
});

test.each(["return", "archive"] as const)(
  "a report waits through a restart: the parent can %s",
  async (action) => {
    const filename = join(tempDir(), "state.sqlite");
    const before = makeFakeDriver("codex");

    const child = await Effect.runPromise(
      Effect.gen(function* () {
        const parent = yield* startParent(before);
        const result = childEvents(parent.session, parent.turns[0]!, "neon", true);
        const taken = childEvents(parent.session, parent.turns[0]!, "foreground", false);
        yield* projectEnded([result, taken], (i) => (i === 0 ? "Still here" : "Already taken"));

        const text = yield* awaitForegroundReports(PARENT, [
          { sessionId: taken.id, name: taken.name },
        ]);

        expect(text).toContain("Already taken");

        return result;
      }).pipe(Effect.provide(testLayer([before], filename)))
    );

    const after = makeFakeDriver("codex");
    await Effect.runPromise(
      Effect.gen(function* () {
        const held = yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "needs-you");
        expect(held.sessions.get(PARENT)?.turns).toHaveLength(1);

        if (action === "archive") {
          yield* dispatch(
            Command.cases.ArchiveSession.make({ sessionId: PARENT, deleteMergedBranch: false })
          );
          yield* dispatch(Command.cases.UnarchiveSession.make({ sessionId: PARENT }));
          const store = yield* EventStore;
          expect(yield* store.subagentReports.pending(PARENT)).toEqual([]);
          expect(after.latest(PARENT)).toBeUndefined();

          return;
        }

        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: PARENT, prompt: "return", attachments: [] })
        );
        yield* waitUntil(() => after.latest(PARENT)?.turns.length === 1);
        yield* finish(after, PARENT, after.latest(PARENT)!.turns[0]!.turnId);
        const report = yield* reportTurn(2);
        expectReferences(report, [child]);
        expect(report.prompt).toContain("Still here");
      }).pipe(Effect.provide(testLayer([after], filename)))
    );
  }
);
