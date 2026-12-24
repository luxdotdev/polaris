import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BackgroundTask,
  Command,
  DomainEvent,
  TurnTrigger,
  PersonId,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  TurnItem,
} from "@polaris/protocol";
import { Clock, Deferred, Duration, Effect, Fiber, Predicate, Stream } from "effect";
import { callHeading } from "../cli/mcpGateway/callFrames.ts";
import { GATEWAY_NAME, GATEWAY_TOOLS } from "../cli/mcpGateway/file.ts";
import { committedEvent } from "../constellation/events.testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { polarisHome } from "../paths.ts";
import { Engine } from "./Engine.ts";
import { sessionTools } from "../mcp/sessions/index.ts";
import { readHistoryTool } from "../mcp/tools/history.ts";
import { EventStore } from "../store/EventStore.ts";
import { awaitForegroundReports } from "../subagents/delivery/index.ts";
import {
  assistant,
  childEvents,
  dispatch,
  expectReferences,
  finish,
  launchChild,
  PARENT,
  PARENT_PROMPT,
  projectEnded,
  recordToolResult,
  respond,
  STARTED_AT,
  startParent,
  testLayerFor,
} from "../subagents/delivery/reports.testing.ts";
import { makeFakeDriver, makeFakes, tempDir, waitFor, waitUntil } from "./testing.ts";

const testLayer = testLayerFor(makeFakes);

const reportTurn = (index = 1) =>
  waitFor(
    (model) =>
      TurnTrigger.guards.SubagentsReported(model.sessions.get(PARENT)?.turns[index]?.trigger),
    undefined,
    "Polaris report Turn"
  ).pipe(Effect.map((model) => model.sessions.get(PARENT)!.turns[index]!));

const foregroundWait = () => {
  const ready = Deferred.makeUnsafe<void>();
  let watching = false;

  const wrap = (store: EventStore["Service"]): EventStore["Service"] => ({
    ...store,
    subscribe: (options) =>
      store
        .subscribe(options)
        .pipe(
          Effect.tap(() =>
            watching && options?.filter !== undefined && options.sessionId === undefined
              ? Deferred.succeed(ready, undefined)
              : Effect.void
          )
        ),
  });

  return {
    ready: Deferred.await(ready),
    wrap,
    watch: () => {
      watching = true;
    },
  };
};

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

test("a child whose Harness crashes while Idle still reports, and the parent hears its work is unconfirmed", async () => {
  const driver = makeFakeDriver("codex");
  const childDriver = makeFakeDriver("antigravity");
  await Effect.runPromise(
    Effect.gen(function* () {
      const parent = yield* startParent(driver);
      const neon = childEvents(parent.session, parent.turns[0]!, "neon", true);
      yield* launchChild(neon, childDriver);
      yield* respond(childDriver, neon, [assistant("Final finding")]);
      const task = new BackgroundTask({ id: "watch", kind: "command", description: "Watch" });
      childDriver.latest(neon.id)!.emit(HarnessEvent.BackgroundTasksChanged({ tasks: [task] }));
      yield* finish(childDriver, neon.id, neon.turn.id);
      yield* waitFor((m) => m.sessions.get(neon.id)?.session.state === "idle");
      childDriver.latest(neon.id)!.emit(HarnessEvent.Exited({ error: "stream disconnected" }));
      yield* waitFor((m) => m.sessions.get(neon.id)?.session.state === "dormant");

      yield* finish(driver, PARENT, parent.turns[0]!.id);
      const report = yield* reportTurn();
      expectReferences(report, [neon]);
      expect(report.prompt).toContain("Final finding");
      expect(report.prompt).toContain(
        "The harness has not confirmed that prior work stopped for neon."
      );
    }).pipe(Effect.provide(testLayer([driver, childDriver])))
  );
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
  const waiting = foregroundWait();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const parent = yield* startParent(driver);
        const child = childEvents(parent.session, parent.turns[0]!, "neon", false);
        yield* launchChild(child, driver);
        const store = yield* EventStore;
        waiting.watch();

        const call = yield* awaitForegroundReports(PARENT, [
          { sessionId: child.id, name: child.name },
        ]).pipe(Effect.forkScoped);

        yield* waiting.ready;
        expect(call.pollUnsafe()).toBeUndefined();
        yield* respond(driver, child, [assistant("Foreground answer")]);
        yield* finish(driver, child.id, child.turn.id);
        const result = yield* Fiber.join(call);
        expect(result).toStartWith("Finished: neon.");
        expect(result).toContain("Foreground answer");
        yield* recordToolResult(driver, parent.turns[0]!.id, result);
        yield* finish(driver, PARENT, parent.turns[0]!.id);
        yield* waitFor((m) => m.sessions.get(PARENT)?.session.state === "idle");
        expect(yield* store.subagentReports.pending(PARENT)).toEqual([]);
        expect(driver.latest(PARENT)?.turns.map(({ prompt }) => prompt)).toEqual([PARENT_PROMPT]);
      })
    ).pipe(Effect.provide(testLayer([driver], undefined, waiting.wrap)))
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
      const live = yield* Clock.Clock;
      const armed = yield* Deferred.make<void>();
      const elapsed = yield* Deferred.make<void>();

      const clock: Clock.Clock = {
        currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
        currentTimeMillis: live.currentTimeMillis,
        currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
        currentTimeNanos: live.currentTimeNanos,
        monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: live.monotonicTimeNanos,
        sleep: (duration) =>
          Duration.toMillis(duration) === 20
            ? Deferred.succeed(armed, undefined).pipe(Effect.andThen(Deferred.await(elapsed)))
            : live.sleep(duration),
      };

      const pending = yield* awaitForegroundReports(PARENT, children, 20).pipe(
        Effect.provideService(Clock.Clock, clock),
        Effect.forkChild
      );

      yield* Deferred.await(armed);
      expect(pending.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(elapsed, undefined);
      const text = yield* Fiber.join(pending);
      expect(text).toStartWith("Still running after 45 minutes: late.");
      expect(text).toContain("Ready immediately");
      expect(text).toEndWith("The remaining reports will arrive after this Turn ends.");
      yield* recordToolResult(driver, parent.turns[0]!.id, {
        content: [{ type: "text", text: `Started: done, late.\n${text}\nA finding` }],
      });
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
      yield* recordToolResult(driver, parent.turns[0]!.id, [{ type: "text", text: response }]);
      yield* finish(driver, PARENT, parent.turns[0]!.id);
      const report = yield* reportTurn();
      expectReferences(report, [background]);
      expect(report.prompt).toContain("Private subagent details were withheld.");
      expect(report.prompt).not.toContain(privateText);
    }).pipe(Effect.provide(testLayer([driver])))
  );
});

test("a gateway call's foreground report is receipted when a live secret is redacted in a sibling result (ENG-1436)", async () => {
  const driver = makeFakeDriver("codex");
  const value = "tskey-auth-sibling-of-the-report";

  // A live secret of another session, under a name the store's start-up sweep takes as its own.
  const secrets = join(
    polarisHome(),
    "secrets",
    "sessions",
    Buffer.from("eng-1436").toString("hex")
  );

  mkdirSync(secrets, { recursive: true });
  // The sweep arms only names the store writes: 32 hex digits.
  writeFileSync(join(secrets, "5eed".repeat(8)), value);

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const parent = yield* startParent(driver);
          const turnId = parent.turns[0]!.id;
          const taken = childEvents(parent.session, parent.turns[0]!, "foreground", false);
          yield* projectEnded([taken], () => "Already taken");

          const report = yield* awaitForegroundReports(PARENT, [
            { sessionId: taken.id, name: taken.name },
          ]);

          const store = yield* EventStore;
          const sibling = `the key is ${value}`;
          const pending = store.subagentReports.pending(PARENT);
          expect((yield* pending).map(({ turn }) => turn.id)).toEqual([taken.turn.id]);

          const recorded = yield* committedEvent(
            (event) =>
              DomainEvent.guards.TurnItemCompleted(event) && event.item.id === "gateway-call"
          );

          driver.latest(PARENT)!.emit(
            HarnessEvent.ItemCompleted({
              turnId,
              item: TurnItem.cases.ToolCall.make({
                id: "gateway-call",
                name: `${GATEWAY_NAME}.${GATEWAY_TOOLS.call}`,
                kind: "mcp",
                mcp: { server: GATEWAY_NAME, tool: GATEWAY_TOOLS.call },
                input: {
                  calls: ["polaris.subagent", "polaris.status"].map((tool) => ({ tool })),
                },
                output: [
                  callHeading(0, "polaris.subagent", true, [report.length]),
                  report,
                  callHeading(1, "polaris.status", true, [sibling.length]),
                  sibling,
                ].map((text) => ({ type: "text", text })),
                status: "completed",
              }),
            })
          );

          const item = JSON.stringify(yield* recorded);
          expect(item).toContain("the key is [secret]");
          expect(item).not.toContain(value);
          expect(yield* pending).toEqual([]);
        })
      ).pipe(Effect.provide(testLayer([driver])))
    );
  } finally {
    rmSync(secrets, { recursive: true, force: true });
  }
});

test.each(["return", "archive"] as const)(
  "a report waits through a restart: the parent can %s",
  async (action) => {
    const filename = join(tempDir(), "state.sqlite");
    const before = makeFakeDriver("codex");

    const child = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const parent = yield* startParent(before);
          const result = childEvents(parent.session, parent.turns[0]!, "neon", true);
          const taken = childEvents(parent.session, parent.turns[0]!, "foreground", false);
          yield* projectEnded([result, taken], (i) => (i === 0 ? "Still here" : "Already taken"));

          const text = yield* awaitForegroundReports(PARENT, [
            { sessionId: taken.id, name: taken.name },
          ]);

          expect(text).toContain("Already taken");
          const store = yield* EventStore;
          const parentTurn = parent.turns[0]!.id;

          const committed = yield* committedEvent(
            (event) =>
              DomainEvent.guards.TurnItemCompleted(event) &&
              event.turnId === parentTurn &&
              event.sessionId === PARENT &&
              event.item.id === "foreground-tool"
          );

          expect((yield* store.subagentReports.pending(PARENT)).map(({ turn }) => turn.id)).toEqual(
            [result.turn.id, taken.turn.id]
          );
          yield* recordToolResult(before, parentTurn, text);
          yield* committed;
          expect((yield* store.subagentReports.pending(PARENT)).map(({ turn }) => turn.id)).toEqual(
            [result.turn.id]
          );

          return result;
        })
      ).pipe(Effect.provide(testLayer([before], filename)))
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
