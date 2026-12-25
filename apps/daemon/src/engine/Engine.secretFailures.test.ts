/** What the Daemon records when the Harness refuses quotes no live secret (ENG-1775, ADR 0089). */
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import {
  Command,
  SessionId,
  SessionPlacement,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { Effect, Layer, Logger, Predicate, type Scope, Stream } from "effect";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { registerLiveRedaction } from "../secrets/liveRedaction.ts";
import { sessionRedaction } from "../secrets/sessionRedaction.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const VALUE = "tskey-auth-k3y-never-logged";

const S = SessionId.make("secret-failure");

const quotes = new HarnessError({ harness: "claude", message: `bad key ${VALUE}` });

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

/** Every event payload in the log, as stored. */
const loggedPayloads = (filename: string) => {
  const db = new Database(filename, { readonly: true });

  try {
    return db
      .query<{ payload: string }, []>("SELECT payload FROM events")
      .all()
      .map((row) => row.payload)
      .join("\n");
  } finally {
    db.close();
  }
};

/** Runs `program` on a session whose first Turn is working, with the secret live. */
const run = async <A, E>(
  driver: FakeDriver,
  program: (filename: string) => Effect.Effect<A, E, Engine | EventStore | Scope.Scope>
) => {
  const filename = join(tempDir(), "state.sqlite");
  const lines: Array<string> = [];

  const layer = engineLayer({ filename, fakes: makeFakes(), drivers: [driver] }).pipe(
    Layer.provideMerge(
      Logger.layer([Logger.make((entry) => void lines.push(Logger.formatSimple.log(entry)))])
    )
  );

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* registerLiveRedaction(() => sessionRedaction([VALUE]));
        yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
        const model = yield* waitFor((m) => m.workspaces.size > 0);
        yield* dispatch(
          Command.cases.StartSession.make({
            sessionId: S,
            workspaceId: [...model.workspaces.values()][0]!.id,
            harness: "claude",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: "go",
            attachments: [],
          })
        );
        yield* waitUntil(() => driver.latest(S)?.turns.length === 1);
        yield* program(filename);
      })
    ).pipe(Effect.provide(layer))
  );

  return { lines, payloads: loggedPayloads(filename) };
};

test("a session that fails outside a Turn records and logs no live secret", async () => {
  const fake = makeFakeDriver("claude");
  let refusing = false;

  const driver = {
    ...fake,
    driver: {
      ...fake.driver,
      open: (options: Parameters<typeof fake.driver.open>[0]) =>
        Effect.suspend(() => (refusing ? Effect.fail(quotes) : fake.driver.open(options))),
    },
  };

  const { lines, payloads } = await run(driver, () =>
    Effect.gen(function* () {
      const harness = driver.latest(S)!;
      harness.emit(
        HarnessEvent.TurnEnded({
          turnId: harness.turns[0]!.turnId,
          status: "completed",
          error: null,
        })
      );
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
      yield* dispatch(Command.cases.OpenInTerminal.make({ sessionId: S }));
      refusing = true;
      yield* dispatch(Command.cases.ReturnFromTerminal.make({ sessionId: S }));

      const model = yield* waitFor((m) => m.sessions.get(S)?.session.state === "failed");
      expect(model.sessions.get(S)!.session.lastError).toBe("bad key [secret]");
    })
  );

  expect(lines.join("\n")).toContain("failed: bad key [secret]");
  expect(lines.join("\n")).not.toContain(VALUE);
  expect(payloads).not.toContain(VALUE);
});

test("a refused steer records the Harness's words without the live secret they quote", async () => {
  const driver = makeFakeDriver("claude", { steer: true, refuseSteer: quotes });

  const { payloads } = await run(driver, (filename) =>
    Effect.gen(function* () {
      yield* dispatch(Command.cases.Steer.make({ sessionId: S, text: "go on", attachments: [] }));
      yield* waitUntil(() => loggedPayloads(filename).includes("bad key"));
    })
  );

  expect(payloads).toContain("bad key [secret]");
  expect(payloads).not.toContain(VALUE);
});

test("a message a Harness-started Turn refused records its words without the live secret", async () => {
  const fake = makeFakeDriver("claude");

  const driver = {
    ...fake,
    driver: {
      ...fake.driver,
      open: (options: Parameters<typeof fake.driver.open>[0]) =>
        Effect.map(fake.driver.open(options), (port) => ({
          ...port,
          steerTurn: () => Effect.fail(quotes),
        })),
    },
  };

  const { payloads } = await run(driver, (filename) =>
    Effect.gen(function* () {
      const harness = driver.latest(S)!;
      harness.emit(
        HarnessEvent.TurnEnded({
          turnId: harness.turns[0]!.turnId,
          status: "completed",
          error: null,
        })
      );
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
      harness.emit(
        HarnessEvent.TurnStarted({
          turnId: TurnId.make("auto"),
          prompt: "",
          trigger: TurnTrigger.cases.BackgroundTasksReported.make({
            tasks: [{ id: "cmd", kind: "command" }],
          }),
        })
      );
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "working");
      yield* dispatch(
        Command.cases.SendTurn.make({ sessionId: S, prompt: "and this", attachments: [] })
      );
      yield* waitUntil(() => loggedPayloads(filename).includes("bad key"));
    })
  );

  expect(payloads).toContain("bad key [secret]");
  expect(payloads).not.toContain(VALUE);
});

test("a running item's snapshots never end inside a live secret, whatever its kind (V-309)", async () => {
  const driver = makeFakeDriver("claude");
  const cut = `key ${VALUE.slice(0, -2)}`;

  const items = [
    TurnItem.cases.ToolCall.make({
      id: "tool",
      startedAt: null,
      name: "deploy",
      input: {},
      output: cut,
      status: "running",
    }),
    TurnItem.cases.AssistantMessage.make({ id: "said", text: cut, startedAt: null }),
    TurnItem.cases.Reasoning.make({ id: "thought", text: cut, startedAt: null, endedAt: null }),
  ];

  const shown: Array<string> = [];

  const { payloads } = await run(driver, () =>
    Effect.gen(function* () {
      const live = yield* (yield* EventStore).subscribe({ sessionId: S });
      yield* Stream.runForEach(live, (item) =>
        Effect.sync(() => {
          if (Predicate.isTagged(item, "ItemProgress")) shown.push(JSON.stringify(item.item));
        })
      ).pipe(Effect.forkScoped);

      const harness = driver.latest(S)!;
      const { turnId } = harness.turns[0]!;

      for (const item of items) harness.emit(HarnessEvent.ItemUpdated({ turnId, item }));
      yield* waitUntil(() => shown.length === items.length);

      const said = TurnItem.cases.AssistantMessage.make({ id: "said", text: cut, startedAt: null });
      harness.emit(HarnessEvent.ItemCompleted({ turnId, item: said }));
      harness.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
      yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
    })
  );

  for (const snapshot of shown) {
    expect(snapshot).toContain('"key "');
    expect(snapshot).not.toContain("tskey");
  }

  // The finished item carries its whole text: nothing more can follow what was held.
  expect(payloads).toContain(`"text":"${cut}"`);
});
