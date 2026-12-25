import { expect, test } from "bun:test";
import {
  BackgroundTask,
  CommandId,
  DomainEvent,
  SessionId,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { Clock, Deferred, Effect, Fiber, Predicate, Queue } from "effect";
import { TestClock } from "effect/testing";
import { finish, send, session, signal, WORKER } from "../../constellation/delivery/testing.ts";
import { EventStore, LiveItem } from "../../store/EventStore.ts";
import {
  HistoryOutcome,
  NotifyOutcome,
  WaitOutcome,
  sessionTools,
  TRANSCRIPT_LIMIT,
} from "./index.ts";
import { notifier, NOTIFY_INTERVAL_MS } from "./notify.ts";

const textOrNull = (outcome: HistoryOutcome) =>
  HistoryOutcome.$is("Text")(outcome) ? outcome.text : null;

const run = <A, E>(effect: Effect.Effect<A, E, EventStore>) =>
  Effect.runPromise(effect.pipe(Effect.provide(EventStore.layerSqlite(":memory:"))));

const created = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(WORKER) })]),
  });

  return store;
});

const item = Effect.fnUntraced(function* (sessionId: SessionId, value: TurnItem) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(sessionId)!.turns.at(-1)!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId,
          turnId: turn.id,
          item: value,
          subagentId: null,
        }),
      ]),
  });
});

const command = (id: string, output: string) =>
  TurnItem.cases.CommandExecution.make({
    id,
    startedAt: null,
    command: "bun test",
    cwd: "/tmp",
    output,
    exitCode: 0,
    status: "completed",
  });

const tasks = (...ids: ReadonlyArray<string>) =>
  signal(WORKER, {
    type: "harness.backgroundTasksChanged",
    tasks: ids.map((id) => new BackgroundTask({ id, kind: "command", description: `run ${id}` })),
  });

test("a transcript lists the latest Turns with replies, commands and their output tails", async () => {
  const text = await run(
    Effect.gen(function* () {
      const store = yield* created;
      yield* send(WORKER, "Fix the parser");
      yield* item(
        WORKER,
        TurnItem.cases.AssistantMessage.make({ id: "a1", text: "Looking.", startedAt: null })
      );
      yield* item(
        WORKER,
        command("c1", Array.from({ length: 30 }, (_, n) => `line ${n}`).join("\n"))
      );
      yield* finish(WORKER);
      yield* send(WORKER, "Now the tests");

      return textOrNull(
        yield* sessionTools(store).transcript(WORKER, WORKER, { turns: 2, since: null })
      );
    })
  );

  expect(text).toContain("## Turn 1 · completed");
  expect(text).toContain("Prompt: Fix the parser");
  expect(text).toContain("Assistant: Looking.");
  expect(text).toContain("$ bun test (exit 0)");
  expect(text).toContain("line 29");
  expect(text).not.toContain("line 3\n");
  expect(text).toContain("## Turn 2 · working");
});

test("since pages back; turns bounds the count; an unknown session is null", async () => {
  const [paged, latest, missing] = await run(
    Effect.gen(function* () {
      const store = yield* created;

      for (const prompt of ["one", "two", "three"]) {
        yield* send(WORKER, prompt);
        yield* finish(WORKER);
      }

      const tools = sessionTools(store);

      return [
        textOrNull(yield* tools.transcript(WORKER, WORKER, { turns: 1, since: 2 })),
        textOrNull(yield* tools.transcript(WORKER, WORKER, { turns: 1, since: null })),
        textOrNull(
          yield* tools.transcript(WORKER, SessionId.make("nobody"), { turns: 1, since: null })
        ),
      ] as const;
    })
  );

  expect(paged).toContain("Prompt: two");
  expect(paged).not.toContain("Prompt: three");
  expect(latest).toContain("Prompt: three");
  expect(latest).not.toContain("Prompt: two");
  expect(missing).toBeNull();
});

/** A Turn the Harness starts by itself after a background task reports. */
const continued = Effect.fnUntraced(function* (id: string) {
  yield* signal(WORKER, {
    type: "harness.turnStarted",
    turnId: TurnId.make(id),
    prompt: "",
    trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
    at: "2026-01-01T00:00:00.000Z",
  });
});

const headings = (text: string | null) =>
  (text ?? "").split("\n").flatMap((line) => /^## Turn \d+( \(continued\))?/.exec(line)?.[0] ?? []);

test("a transcript counts user Turns; the Turns the Harness started come with theirs", async () => {
  const [latest, paged] = await run(
    Effect.gen(function* () {
      const store = yield* created;

      for (const prompt of ["one", "two", "three"]) {
        yield* send(WORKER, prompt);
        yield* finish(WORKER);

        if (prompt === "three") continue;

        yield* continued(`${prompt}-a`);
        yield* finish(WORKER);
        yield* continued(`${prompt}-b`);
        yield* finish(WORKER);
      }

      const tools = sessionTools(store);

      return [
        textOrNull(yield* tools.transcript(WORKER, WORKER, { turns: 2, since: null })),
        textOrNull(yield* tools.transcript(WORKER, WORKER, { turns: 1, since: 1 })),
      ] as const;
    })
  );

  expect(headings(latest)).toEqual([
    "## Turn 2",
    "## Turn 2 (continued)",
    "## Turn 2 (continued)",
    "## Turn 3",
  ]);
  expect(latest).toContain("Prompt: two");
  expect(headings(paged)).toEqual(["## Turn 1", "## Turn 1 (continued)", "## Turn 1 (continued)"]);
});

const countTranscriptRows = (store: EventStore["Service"], loaded: Array<number>) =>
  sessionTools({
    ...store,
    readTurns: (options) =>
      store
        .readTurns(options)
        .pipe(Effect.tap((rows) => Effect.sync(() => loaded.push(rows.length)))),
  });

test("latest and numbered one-Turn pages read only the requested rows of a 150-Turn history", async () => {
  await run(
    Effect.gen(function* () {
      const store = yield* created;

      for (let n = 1; n <= 150; n++) {
        yield* send(WORKER, `prompt ${n}`);
        yield* finish(WORKER);
      }

      const loaded: Array<number> = [];
      const tools = countTranscriptRows(store, loaded);

      for (const [since, number] of [
        [null, 150],
        [50, 50],
      ] as const) {
        const text = textOrNull(yield* tools.transcript(WORKER, WORKER, { turns: 1, since }));

        expect(headings(text)).toEqual([`## Turn ${number}`]);
        expect(text).toContain(`Prompt: prompt ${number}`);
      }

      expect(loaded).toEqual([1, 1]);
    })
  );
});

test("a user Turn with many continuations loads 41 rows and names the first one left out", async () => {
  const loaded: Array<number> = [];

  const text = await run(
    Effect.gen(function* () {
      const store = yield* created;
      yield* send(WORKER, "one");
      yield* finish(WORKER);

      for (const n of Array.from({ length: 45 }, (_, i) => i)) {
        yield* continued(`auto-${n}`);
        yield* item(
          WORKER,
          TurnItem.cases.AssistantMessage.make({
            id: `a-${n}`,
            text: `report ${n}.`,
            startedAt: null,
          })
        );
        yield* finish(WORKER);
      }

      return textOrNull(
        yield* countTranscriptRows(store, loaded).transcript(WORKER, WORKER, { turns: 1, since: 1 })
      );
    })
  );

  expect(loaded).toEqual([41]);
  expect(text).toContain("Assistant: report 44.");
  expect(text).toContain("Assistant: report 5.");
  expect(text).not.toContain("Assistant: report 4.");
  expect(text).toContain(
    "## Turn 1 (continued) and earlier: left out (too long). Use read_history with turn auto-4."
  );
});

test("a long transcript stays within its budget, newest Turn first to keep", async () => {
  const text = await run(
    Effect.gen(function* () {
      const store = yield* created;

      for (const n of [1, 2, 3]) {
        yield* send(WORKER, `turn ${n}`);

        for (const m of Array.from({ length: 12 }, (_, i) => i))
          yield* item(
            WORKER,
            TurnItem.cases.AssistantMessage.make({
              id: `a${n}-${m}`,
              text: "x".repeat(1_900),
              startedAt: null,
            })
          );
        yield* finish(WORKER);
      }

      return (
        textOrNull(
          yield* sessionTools(store).transcript(WORKER, WORKER, { turns: 3, since: null })
        ) ?? ""
      );
    })
  );

  expect(text.length).toBeLessThan(TRANSCRIPT_LIMIT * 1.2);
  expect(text).toContain("Prompt: turn 3");
  expect(text).toContain("left out (too long)");
});

const startWait = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  task: string | null,
  timeoutMs: number
) {
  const clock = yield* TestClock.make();
  const timerStarted = yield* Deferred.make<void>();
  const reads = yield* Queue.unbounded<ReadonlyArray<string>>();
  const seen: Array<ReadonlyArray<string>> = [];
  const admitted: string[] = [];

  const observed: EventStore["Service"] = {
    ...store,
    subscribe: (options) =>
      store.subscribe({
        ...options,
        filter: (item) => {
          const matches = options?.filter?.(item) ?? true;

          if (matches)
            admitted.push(Predicate.isTagged(item, "Event") ? item.envelope.event._tag : item._tag);

          return matches;
        },
      }),
    model: store.model.pipe(
      Effect.tap((model) => {
        const ids = model.sessions.get(WORKER)?.session.backgroundTasks.map(({ id }) => id) ?? [];
        seen.push(ids);

        return Queue.offer(reads, ids);
      })
    ),
  };

  const waiting = yield* sessionTools(observed)
    .waitForCommand(WORKER, { task, timeoutMs })
    .pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (duration) =>
          Effect.gen(function* () {
            const sleep = yield* Effect.forkChild(clock.sleep(duration), {
              startImmediately: true,
            });

            yield* Deferred.succeed(timerStarted, undefined);
            yield* Fiber.join(sleep);
          }),
      }),
      Effect.forkScoped
    );

  yield* Deferred.await(timerStarted);

  return { waiting, clock, reads, seen, admitted };
});

const withTasks = (ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const store = yield* created;
    yield* send(WORKER);
    yield* signal(WORKER, { type: "harness.opened" });

    if (ids.length > 0) yield* tasks(...ids);

    return store;
  });

test("waiting returns when the watched background command finishes, with its output", async () => {
  const outcome = await run(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* withTasks(["c1", "c2"]);
        const { waiting, reads } = yield* startWait(store, "c1", 5_000);
        expect(yield* Queue.take(reads)).toEqual(["c1", "c2"]);
        yield* item(WORKER, command("c1", "12 pass"));
        yield* tasks("c2");

        return yield* Fiber.join(waiting);
      })
    )
  );

  const finished = WaitOutcome.$is("Finished")(outcome) ? outcome.finished : [];
  expect(finished.map((f) => f.task.id)).toEqual(["c1"]);
  expect(finished[0]?.command?.output).toBe("12 pass");
});

test("waiting for a command skips Deltas and unrelated Session events", () =>
  run(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* withTasks(["c1"]);
        const turnId = (yield* store.model).sessions.get(WORKER)!.turns.at(-1)!.id;
        const { waiting, seen, admitted } = yield* startWait(store, "c1", 1_000);

        for (let n = 0; n < 64; n++)
          yield* store.publishEphemeral(
            LiveItem.Delta({
              sessionId: WORKER,
              turnId,
              itemId: "streaming-message",
              field: "text",
              text: "delta",
              subagentId: null,
            })
          );

        yield* item(WORKER, command("c1", "12 pass"));
        yield* tasks();
        const result = yield* Fiber.join(waiting);
        expect(
          WaitOutcome.$is("Finished")(result) ? result.finished.map((entry) => entry.task.id) : []
        ).toEqual(["c1"]);
        expect(admitted).toEqual(["SessionBackgroundTasksChanged"]);
        // Initial snapshot, the task-change wakeup, then final state and output lookup.
        expect(seen).toEqual([["c1"], [], [], []]);
      })
    )
  ));

test("waiting times out with what still runs, and is idle when nothing runs", async () => {
  const [running, idle, missing] = await run(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* withTasks([]);
        const tools = sessionTools(store);
        const idle = yield* tools.waitForCommand(WORKER, { task: null, timeoutMs: 10 });
        yield* tasks("c1");
        const missing = yield* tools.waitForCommand(WORKER, { task: "gone", timeoutMs: 10 });
        const { waiting, clock } = yield* startWait(store, null, 30);
        yield* clock.adjust(30);

        return [yield* Fiber.join(waiting), idle, missing] as const;
      })
    )
  );

  expect(running).toEqual(
    WaitOutcome.Running({
      running: [new BackgroundTask({ id: "c1", kind: "command", description: "run c1" })],
      finished: [],
    })
  );
  expect(idle).toEqual(WaitOutcome.Idle({ task: null }));
  expect(missing).toEqual(WaitOutcome.Idle({ task: "gone" }));
});

test("a timed-out wait keeps the commands that finished during it, with their output", async () => {
  const outcome = await run(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* withTasks(["c1", "c2"]);
        const { waiting, clock, reads } = yield* startWait(store, null, 150);
        expect(yield* Queue.take(reads)).toEqual(["c1", "c2"]);
        yield* item(WORKER, command("c1", "12 pass"));
        yield* tasks("c2");
        expect(yield* Queue.take(reads)).toEqual(["c2"]);
        yield* clock.adjust(150);

        return yield* Fiber.join(waiting);
      })
    )
  );

  const { running, finished } = WaitOutcome.$is("Running")(outcome)
    ? outcome
    : { running: [], finished: [] };

  expect(running.map((task) => task.id)).toEqual(["c2"]);
  expect(finished.map((entry) => [entry.task.id, entry.command?.output])).toEqual([
    ["c1", "12 pass"],
  ]);
});

test("waiting on a named command that already finished answers with its output", async () => {
  const outcome = await run(
    Effect.gen(function* () {
      const store = yield* created;
      yield* send(WORKER);
      yield* signal(WORKER, { type: "harness.opened" });
      yield* item(WORKER, command("c1", "12 pass"));

      return yield* sessionTools(store).waitForCommand(WORKER, { task: "c1", timeoutMs: 10 });
    })
  );

  const finished = WaitOutcome.$is("Finished")(outcome) ? outcome.finished : [];
  expect(finished.map((entry) => [entry.task.id, entry.task.description])).toEqual([
    ["c1", "bun test"],
  ]);
  expect(finished[0]?.command?.output).toBe("12 pass");
});

test("notify records SessionNotified once per id, at most once per interval per session", async () => {
  let now = 1_000_000;

  const [outcomes, notified] = await run(
    Effect.gen(function* () {
      const store = yield* created;
      const { notify } = notifier(store, () => now);
      const input = { title: "Done", body: "All green" };

      const first = yield* notify(WORKER, input, CommandId.make("n1"));
      const retry = yield* notify(WORKER, input, CommandId.make("n1"));
      const soon = yield* notify(WORKER, input, CommandId.make("n2"));
      now += NOTIFY_INTERVAL_MS;
      const later = yield* notify(WORKER, input, CommandId.make("n3"));
      const nobody = yield* notify(SessionId.make("nobody"), input, CommandId.make("n4"));
      const model = yield* store.model;

      const events = yield* store.readEvents({
        after: 0,
        upTo: model.sequence,
        sessionId: WORKER,
        eventTypes: ["SessionNotified"],
      });

      return [[first, retry, soon, later, nobody], events] as const;
    })
  );

  expect(outcomes).toEqual([
    NotifyOutcome.Sent(),
    NotifyOutcome.AlreadySent(),
    NotifyOutcome.RateLimited({ retryInSeconds: 30 }),
    NotifyOutcome.Sent(),
    NotifyOutcome.NotFound(),
  ]);
  expect(notified.map((e) => `${e.commandId ?? ""} ${e.event._tag}`)).toEqual([
    "n1 SessionNotified",
    "n3 SessionNotified",
  ]);
});

test("an automatic notification is sent once per cause, and the agent's notify after it collapses", async () => {
  let now = 1_000_000;

  const [outcomes, notified] = await run(
    Effect.gen(function* () {
      const store = yield* created;
      const notifications = notifier(store, () => now);

      const question = {
        sessionId: WORKER,
        constellationId: "c1",
        about: [],
        id: "attention:c1:question:a1:base",
        title: "A1 asks you",
        body: "Which base should I use?",
      };

      const first = yield* notifications.automatic(question);
      const again = yield* notifications.automatic(question);

      // The same worker asking again at once waits out the interval.
      const flood = yield* notifications.automatic({
        ...question,
        id: "attention:c1:question:a1:2",
      });

      now += 1_000;

      const echo = yield* notifications.notify(
        WORKER,
        { title: "I asked you", body: "" },
        CommandId.make("n1")
      );

      now += NOTIFY_INTERVAL_MS;

      const later = yield* notifications.notify(
        WORKER,
        { title: "Done", body: "" },
        CommandId.make("n2")
      );

      const waited = yield* notifications.automatic({
        ...question,
        id: "attention:c1:question:a1:2",
      });

      const model = yield* store.model;

      const events = yield* store.readEvents({
        after: 0,
        upTo: model.sequence,
        sessionId: WORKER,
        eventTypes: ["SessionNotified"],
      });

      return [[first, again, flood, echo, later, waited], events] as const;
    })
  );

  expect(outcomes).toEqual([
    "Done",
    "Done",
    "Limited",
    NotifyOutcome.Collapsed(),
    NotifyOutcome.Sent(),
    "Done",
  ]);
  expect(
    notified.map((e) =>
      Predicate.isTagged(e.event, "SessionNotified")
        ? [
            e.event.notification.title,
            e.event.notification.automatic,
            e.event.notification.constellationId,
          ]
        : null
    )
  ).toEqual([
    ["A1 asks you", true, "c1"],
    ["Done", false, null],
    ["A1 asks you", true, "c1"],
  ]);
});
