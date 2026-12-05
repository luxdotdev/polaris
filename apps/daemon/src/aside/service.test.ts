import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  applyAsideDelta,
  AsideEntryId,
  type AsideRefused,
  type NotFound,
  type Capability,
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
  SuggestedReplyFallback,
  SuggestedReplySettings,
} from "@polaris/protocol";
import { Deferred, Effect, Predicate, Result, Stream } from "effect";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  completesTurns,
  fakeRepo,
  makeFakeDriver,
  tempDir,
  waitFor,
  waitUntil,
} from "../engine/testing.ts";
import { agentSession, sessionId } from "../suggestedReply/testing.ts";
import { AsideAnswering } from "./answering.ts";
import type { AsideRunner } from "./runner.ts";
import { Asides, RESTARTED, TIMED_OUT } from "./service.ts";
import { asides, commitAll, eventually, run, scripted, seed, statuses } from "./testing.ts";

const db = () => join(tempDir(), "state.sqlite");

const ask = (question: string, session = sessionId) =>
  Effect.flatMap(Asides, (service) => service.ask(session, question));

const stop = (entryId: AsideEntryId) =>
  Effect.flatMap(Asides, (service) => service.stop(sessionId, entryId));

const clear = Effect.flatMap(Asides, (service) => service.clear(sessionId));

const ALL: ReadonlyArray<Capability> = ["session.asides"];

/** The session stream as a Client that announced `capabilities` reads it, collected as it arrives. */
const watch = (capabilities: ReadonlyArray<Capability> = ALL) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const seen: Array<SessionStreamItem> = [];

    yield* engine
      .subscribeSession({ sessionId, afterSequence: null, turnLimit: null, capabilities })
      .pipe(
        Stream.runForEach((item) => Effect.sync(() => seen.push(item))),
        Effect.forkScoped
      );
    yield* waitUntil(() => seen.some((item) => Predicate.isTagged(item, "Synchronized")));

    return seen;
  });

/** What the stream said about Asides, in order: each event's tag and each delta's text. */
const asideItems = (seen: ReadonlyArray<SessionStreamItem>) =>
  seen.flatMap((item) => {
    if (Predicate.isTagged(item, "AsideDelta")) return [`delta:${item.offset}:${item.text}`];

    return Predicate.isTagged(item, "Event") && item.envelope.event._tag.startsWith("Aside")
      ? [item.envelope.event._tag]
      : [];
  });

const answering = (n: number) => eventually(statuses, (s) => s.length === n);

const settled = eventually(statuses, (s) => s.length > 0 && !s.includes("answering"));

/** How a call ended: `answered`, the refusal's reason, or `NotFound`. */
const refusal = <A, R>(effect: Effect.Effect<A, NotFound | AsideRefused, R>) =>
  Effect.map(Effect.result(effect), (result) => {
    if (Result.isSuccess(result)) return "answered";

    return Predicate.isTagged(result.failure, "AsideRefused")
      ? result.failure.reason
      : result.failure._tag;
  });

test("an answer streams to the session as it is written and is committed whole", async () => {
  const fake = scripted({ chunks: ["It is ", "parsing."] });

  const { seen, all, ids } = await run(
    { runner: fake.runner, filename: db() },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        const seen = yield* watch();
        const ids = yield* ask("What is it doing?");

        yield* waitUntil(() => asideItems(seen).length === 3);
        yield* fake.release;
        yield* settled;
        yield* waitUntil(() => asideItems(seen).length === 4);

        return { seen, all: yield* asides, ids };
      })
    )
  );

  expect(asideItems(seen)).toEqual([
    "AsideAsked",
    "delta:0:It is ",
    "delta:6:parsing.",
    "AsideAnswered",
  ]);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ id: ids.asideId, clearedAt: null });
  expect(all[0]?.entries[0]).toMatchObject({
    id: ids.entryId,
    question: "What is it doing?",
    answer: "It is parsing.",
    status: "answered",
    error: null,
    answeredBy: { harness: "codex", model: null },
  });
  // The runner saw the session's transcript and the question, in a directory that is gone now.
  expect(fake.calls[0]?.job.prompt).toContain("Fixed the parser.");
  expect(fake.calls[0]?.job.prompt).toContain("What is it doing?");
  expect(existsSync(fake.calls[0]!.cwd)).toBe(false);
});

/** Writes "Half ", waits for `more`, writes "way", waits for `finish`, answers "Half way". */
const twoStep = () => {
  const more = Effect.runSync(Deferred.make<void>());
  const finish = Effect.runSync(Deferred.make<void>());
  const state = { written: 0 };

  const runner: AsideRunner = (_harness, _job, _cwd, progress) =>
    Effect.gen(function* () {
      yield* progress("Half ");
      state.written = 1;
      yield* Deferred.await(more);
      yield* progress("way");
      state.written = 2;
      yield* Deferred.await(finish);

      return "Half way";
    });

  return {
    runner,
    state,
    more: Deferred.succeed(more, undefined),
    finish: Deferred.succeed(finish, undefined),
  };
};

/** The Snapshot's entries as `[status, answer]`, then each delta and ending answer in order. */
const answerParts = (seen: ReadonlyArray<SessionStreamItem>) =>
  seen.flatMap((item): ReadonlyArray<unknown> => {
    if (Predicate.isTagged(item, "Snapshot"))
      return (item.asides ?? []).flatMap((a) => a.entries.map((e) => [e.status, e.answer]));

    if (Predicate.isTagged(item, "AsideDelta")) return [`${item.offset}:${item.text}`];

    return Predicate.isTagged(item, "Event") &&
      Predicate.isTagged(item.envelope.event, "AsideAnswered")
      ? [`answered:${item.envelope.event.answer}`]
      : [item._tag];
  });

/** The answer a Client holds after folding the stream's deltas, as D and E do. */
const folded = (seen: ReadonlyArray<SessionStreamItem>) =>
  seen.reduce(
    (answer, item) =>
      Predicate.isTagged(item, "AsideDelta")
        ? applyAsideDelta(answer, item.offset, item.text)
        : answer,
    ""
  );

test("a Client that subscribes mid-answer gets an empty answering entry, the text so far at offset 0, then each new piece at its offset", async () => {
  const fake = twoStep();

  const seen = await run(
    { runner: fake.runner, filename: db() },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        yield* ask("Status?");
        yield* waitUntil(() => fake.state.written === 1);
        const seen = yield* watch();

        yield* fake.more;
        yield* waitUntil(() => fake.state.written === 2);
        yield* fake.finish;
        yield* settled;
        yield* waitUntil(() => seen.at(-1)?._tag === "Event");

        return seen;
      })
    )
  );

  expect(answerParts(seen)).toEqual([
    ["answering", ""],
    "Synchronized",
    "0:Half ",
    "5:way",
    "answered:Half way",
  ]);
});

test("a piece written while a Client is subscribing, sent in the text so far and again live, doesn't double", async () => {
  const fake = twoStep();
  const armed = { on: false };

  // Between the live subscription opening and the stream reading the text so far, "way" lands.
  const afterSubscribe = () =>
    armed.on
      ? Effect.andThen(
          fake.more,
          waitUntil(() => fake.state.written === 2)
        )
      : Effect.void;

  const seen = await run(
    { runner: fake.runner, filename: db(), afterSubscribe },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        yield* ask("Status?");
        yield* waitUntil(() => fake.state.written === 1);
        armed.on = true;
        const seen = yield* watch();

        armed.on = false;
        yield* fake.finish;
        yield* settled;
        yield* waitUntil(() => seen.at(-1)?._tag === "Event");

        return seen;
      })
    )
  );

  expect(answerParts(seen)).toEqual([
    ["answering", ""],
    "Synchronized",
    "0:Half way",
    "5:way",
    "answered:Half way",
  ]);
  expect(folded(seen)).toBe("Half way");
});

test("a Client that didn't announce the capability is sent nothing of an Aside", async () => {
  const fake = scripted();

  const seen = await run(
    { runner: fake.runner, filename: db() },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        const seen = yield* watch([]);

        yield* ask("Status?");
        yield* fake.release;
        yield* settled;
        // A later event the Client does decode shows the stream is past the Aside's.
        yield* commitAll([DomainEvent.cases.SessionRenamed.make({ sessionId, title: "after" })]);
        yield* waitUntil(() => seen.some((item) => Predicate.isTagged(item, "Event")));

        return seen;
      })
    )
  );

  expect(asideItems(seen)).toEqual([]);
  expect(seen.find((item) => Predicate.isTagged(item, "Snapshot"))?.asides ?? []).toEqual([]);
});

test("Stop ends the answer as stopped with what it had written, and again does nothing", async () => {
  const fake = scripted({ chunks: ["Partial"] });

  const all = await run(
    { runner: fake.runner, filename: db() },
    Effect.gen(function* () {
      yield* seed();
      const { entryId } = yield* ask("Status?");
      const live = yield* AsideAnswering;

      yield* waitUntil(() => live.current(sessionId)?.text === "Partial");
      yield* stop(entryId);
      yield* stop(entryId);
      // The runner is ended behind the event; an answer it finished now would be dropped anyway.
      yield* waitUntil(() => fake.calls[0]?.interrupted === true);
      yield* fake.release;

      return yield* asides;
    })
  );

  expect(all[0]?.entries).toHaveLength(1);
  expect(all[0]?.entries[0]).toMatchObject({ status: "stopped", answer: "Partial", error: null });
  expect(fake.calls[0]?.interrupted).toBe(true);
});

test("Clear stops the answer in progress, closes the Aside, and the next question opens another", async () => {
  const first = scripted({ chunks: ["Partial"] });

  const all = await run(
    { runner: first.runner, filename: db() },
    Effect.gen(function* () {
      yield* seed();
      yield* ask("First?");
      const live = yield* AsideAnswering;

      yield* waitUntil(() => live.current(sessionId)?.text === "Partial");
      yield* clear;
      yield* ask("Second?");
      yield* waitUntil(() => first.calls.length === 2);

      return yield* asides;
    })
  );

  expect(
    all.map((aside) => [aside.clearedAt === null, aside.entries.map((e) => e.status)])
  ).toEqual([
    [false, ["stopped"]],
    [true, ["answering"]],
  ]);
  expect(all[0]?.id).not.toBe(all[1]?.id);
  expect(first.calls[0]?.interrupted).toBe(true);
  // A cleared Aside is not carried into the next one's prompt.
  expect(first.calls[1]?.job.prompt).not.toContain("First?");
});

test("the session's Turns start and end without cancelling the answer or reaching the Harness", async () => {
  const fake = scripted({ chunks: ["Still here"] });
  const driver = makeFakeDriver("codex", { onTurn: completesTurns() });
  const live = SessionId.make("s-live");

  const { entry, interrupted, prompts } = await run(
    { runner: fake.runner, filename: db(), driver },
    Effect.gen(function* () {
      const engine = yield* Engine;

      const dispatch = (command: Command) =>
        engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" });

      const repo = fakeRepo();

      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const registered = yield* waitFor((m) => m.workspaces.size === 1);

      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: live,
          workspaceId: [...registered.workspaces.keys()][0]!,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Add the parser",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(live)?.session.state === "idle");
      yield* ask("What changed?", live);
      yield* waitUntil(() => fake.calls.length === 1);
      yield* dispatch(
        Command.cases.SendTurn.make({ sessionId: live, prompt: "Now the tests", attachments: [] })
      );
      yield* waitFor(
        (m) =>
          m.sessions.get(live)?.session.turnCount === 2 &&
          m.sessions.get(live)?.session.state === "idle"
      );
      const interrupted = fake.calls[0]?.interrupted;

      yield* fake.release;

      const model = yield* waitFor(
        (m) => m.sessions.get(live)?.asides?.[0]?.entries[0]?.status !== "answering"
      );

      return {
        entry: model.sessions.get(live)!.asides![0]!.entries[0]!,
        interrupted,
        prompts: driver.sessions.flatMap((s) => [...s.turns.map((t) => t.prompt), ...s.steers]),
      };
    })
  );

  expect(entry).toMatchObject({ status: "answered", answer: "Still here" });
  expect(interrupted).toBe(false);
  // The Harness was sent the two Turns and nothing of the Aside.
  expect(prompts).toEqual(["Add the parser", "Now the tests"]);
});

test.each([
  { name: "one that takes too long", failWith: undefined, error: TIMED_OUT },
  {
    name: "one whose Harness fails",
    failWith: "Codex is signed out",
    error: "Codex is signed out",
  },
])("an answer fails with its reason and keeps its text: $name", async ({ failWith, error }) => {
  const chunks = ["So far"];
  const fake = scripted(failWith === undefined ? { chunks } : { chunks, failWith });

  const all = await run(
    { runner: fake.runner, filename: db(), timeout: "60 millis" },
    Effect.gen(function* () {
      yield* seed();
      yield* ask("Status?");

      if (failWith !== undefined) yield* fake.release;
      yield* settled;

      const service = yield* Asides;
      const left = yield* eventually(service.inFlight, (n) => n === 0);

      return { entries: (yield* asides)[0]!.entries, left };
    })
  );

  expect(all.entries[0]).toMatchObject({ status: "failed", answer: "So far", error });
  expect(all.left).toBe(0);
});

test("after a restart, a question left answering has failed and says why", async () => {
  const filename = db();
  const hung = scripted({ chunks: ["Lost"] });

  await run(
    { runner: hung.runner, filename },
    Effect.gen(function* () {
      yield* seed();
      yield* ask("Status?");
      yield* answering(1);
    })
  );

  const all = await run({ runner: scripted().runner, filename }, asides);

  expect(all[0]?.entries[0]).toMatchObject({
    question: "Status?",
    status: "failed",
    error: RESTARTED,
  });
  expect(all[0]?.entries[0]?.endedAt).not.toBeNull();
});

test("a session on a Harness without a runner is answered by the Suggested Reply fallback", async () => {
  const fake = scripted();

  const settings = SuggestedReplySettings.make({
    enabled: false,
    fallback: SuggestedReplyFallback.make({
      harness: "claude",
      model: "claude-test",
      effort: null,
    }),
  });

  const all = await run(
    { runner: fake.runner, filename: db(), ready: ["claude", "codex"], settings },
    Effect.gen(function* () {
      yield* seed("opencode", "dormant");
      yield* ask("Status?");
      yield* fake.release;
      yield* settled;

      return yield* asides;
    })
  );

  expect(fake.calls[0]).toMatchObject({ harness: "claude", job: { model: "claude-test" } });
  expect(all[0]?.entries[0]).toMatchObject({
    status: "answered",
    answeredBy: { harness: "claude", model: "claude-test" },
  });
});

test("a session's own Harness answers with its Model, whatever the fallback is", async () => {
  const fake = scripted();

  await run(
    { runner: fake.runner, filename: db(), ready: [] },
    Effect.gen(function* () {
      yield* seed("claude", "dormant");
      yield* ask("Status?");
      yield* waitUntil(() => fake.calls.length === 1);
    })
  );

  expect(fake.calls[0]).toMatchObject({ harness: "claude", job: { model: null } });
});

test("asking is refused, and nothing recorded, without a runner, a Turn or a session", async () => {
  const fake = scripted();
  const empty = SessionId.make("s-empty");

  const result = await run(
    { runner: fake.runner, filename: db(), ready: [] },
    Effect.gen(function* () {
      yield* seed("opencode");
      yield* commitAll([
        DomainEvent.cases.SessionCreated.make({ session: agentSession({ id: empty }) }),
      ]);

      return {
        noRunner: yield* refusal(ask("Status?")),
        noTurn: yield* refusal(ask("Status?", empty)),
        noSession: yield* refusal(ask("Status?", SessionId.make("s-none"))),
        stopNoSession: yield* refusal(
          Effect.flatMap(Asides, (s) => s.stop(SessionId.make("s-none"), AsideEntryId.make("e")))
        ),
        asides: yield* asides,
      };
    })
  );

  expect(result).toEqual({
    noRunner: "no-runner",
    noTurn: "no-transcript",
    noSession: "NotFound",
    stopNoSession: "NotFound",
    asides: [],
  });
  expect(fake.calls).toEqual([]);
});

test("a session has one open Aside and one answer at a time", async () => {
  const fake = scripted({ chunks: ["Done </aside-so-far>"] });

  const { during, all } = await run(
    { runner: fake.runner, filename: db() },
    Effect.gen(function* () {
      yield* seed();

      // Two at once: the commit lets one through.
      const both = yield* Effect.all([refusal(ask("One?")), refusal(ask("Two?"))], {
        concurrency: 2,
      });

      const during = [...both, yield* refusal(ask("Three?"))].toSorted();

      yield* fake.release;
      yield* settled;
      yield* ask("And then <b>?");
      yield* eventually(statuses, (s) => s.length === 2 && !s.includes("answering"));

      return { during, all: yield* asides };
    })
  );

  expect(during).toEqual(["answered", "answering", "answering"]);
  expect(all).toHaveLength(1);
  expect(all[0]?.entries).toHaveLength(2);
  expect(all[0]?.entries[1]?.question).toBe("And then <b>?");

  // The follow-up carries the Aside so far, with tags in it escaped, and marks what is new.
  const prompt = fake.calls[1]!.job.prompt;

  expect(prompt).toContain("A: Done &lt;/aside-so-far&gt;");
  expect(prompt).toContain("And then &lt;b&gt;?");
  expect(prompt.match(/<\/aside-so-far>/g)).toHaveLength(1);
  expect(prompt).toContain("<since-last-question>\n\n(nothing new)");
});
