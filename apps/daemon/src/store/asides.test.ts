import { expect, test } from "bun:test";
import { join } from "node:path";
import { Effect, Option, Predicate, Stream } from "effect";
import { tempDir } from "../engine/testing.ts";
import { Asides } from "../aside/service.ts";
import { commitAll, run, scripted, seed } from "../aside/testing.ts";
import { agentSession, sessionId } from "../suggestedReply/testing.ts";
import {
  AsideAnswerer,
  AsideEntryId,
  AsideId,
  DomainEvent,
  EventEnvelope,
  Sequence,
  SessionId,
} from "@polaris/protocol";
import { asidesOf, withLoggedAsides } from "./asides.ts";
import { emptyModel, type ReadModel, type SessionRecord } from "./model.ts";
import { EventStore } from "./EventStore.ts";

test("a restart restores each session's Asides from interleaved events, in order", async () => {
  const filename = join(tempDir(), "state.sqlite");
  const other = SessionId.make("s-other");
  const fake = scripted({ chunks: ["Done."] });

  const questions = (id: SessionId) =>
    Effect.map(
      Effect.flatMap(EventStore, (store) => store.model),
      (model) => {
        const record = model.sessions.get(id);

        return (record === undefined ? [] : asidesOf(record)).map((aside) =>
          aside.entries.map((entry) => `${entry.question}:${entry.status}`)
        );
      }
    );

  await run(
    { runner: fake.runner, filename },
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed();
        yield* commitAll([
          DomainEvent.cases.SessionCreated.make({
            session: agentSession({ id: other, harness: "codex", state: "idle" }),
          }),
        ]);
        const service = yield* Asides;
        const store = yield* EventStore;

        const answers = yield* store.subscribe({
          sessionId,
          filter: (item) =>
            Predicate.isTagged(item, "Event") &&
            DomainEvent.guards.AsideAnswered(item.envelope.event),
        });

        const answered = (entryId: AsideEntryId) =>
          answers.pipe(
            Stream.filter(
              (item) =>
                Predicate.isTagged(item, "Event") &&
                DomainEvent.guards.AsideAnswered(item.envelope.event) &&
                item.envelope.event.entryId === entryId
            ),
            Stream.runHead,
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () =>
                Effect.die(new Error(`Timed out awaiting AsideAnswered for ${entryId}`)),
            }),
            Effect.map(Option.getOrThrowWith(() => new Error(`No AsideAnswered for ${entryId}`)))
          );

        const first = yield* service.ask(sessionId, "one");
        // Another session's question lands between this one's question and its answer.
        yield* commitAll([
          DomainEvent.cases.AsideAsked.make({
            sessionId: other,
            asideId: AsideId.make("a-other"),
            entryId: AsideEntryId.make("e-other"),
            question: "two",
            answeredBy: AsideAnswerer.make({ harness: "codex", model: null }),
            askedAt: "2026-01-01T00:00:00.000Z",
          }),
        ]);
        yield* fake.release;
        yield* answered(first.entryId);
        yield* service.clear(sessionId);
        const third = yield* service.ask(sessionId, "three");
        yield* answered(third.entryId);
      })
    )
  );

  const restored = await run(
    { runner: fake.runner, filename },
    Effect.all({ first: questions(sessionId), second: questions(other) })
  );

  expect(restored.first).toEqual([["one:answered"], ["three:answered"]]);
  // Left answering by the first Daemon, so the restart failed it.
  expect(restored.second).toEqual([["two:failed"]]);
}, 60_000);

test("the startup replay copies the sessions map once, however many Aside events the log holds", () => {
  const record = (id: SessionId): SessionRecord => ({
    session: agentSession({ id }),
    titleLocked: false,
    turns: [],
    pending: new Map(),
    subagents: new Map(),
  });

  const ids = Array.from({ length: 20_000 }, (_, i) => SessionId.make(`s-${i}`));
  let visited = 0;
  const lookedUpBeforeCopy = new Set<SessionId>();

  class CountedSessions extends Map<SessionId, SessionRecord> {
    override get(id: SessionId) {
      if (visited === 0) lookedUpBeforeCopy.add(id);

      return super.get(id);
    }

    override [Symbol.iterator]() {
      const entries = super[Symbol.iterator]();
      const next = entries.next.bind(entries);
      entries.next = () => {
        const entry = next();

        if (!entry.done) visited++;

        return entry;
      };

      return entries;
    }
  }

  const model: ReadModel = {
    ...emptyModel,
    sessions: new CountedSessions(ids.map((id) => [id, record(id)])),
  };

  const envelopes = ids.slice(0, 3_000).map(
    (id, i) =>
      new EventEnvelope({
        sequence: Sequence.make(i + 1),
        occurredAt: "2026-01-01T00:00:00.000Z",
        commandId: null,
        event: DomainEvent.cases.AsideAsked.make({
          sessionId: id,
          asideId: AsideId.make(`a-${i}`),
          entryId: AsideEntryId.make(`e-${i}`),
          question: "why?",
          answeredBy: AsideAnswerer.make({ harness: "codex", model: null }),
          askedAt: "2026-01-01T00:00:00.000Z",
        }),
      })
  );

  const folded = withLoggedAsides(model, envelopes);

  // A copy inside the fold loses instrumentation on the copied map, so also check when it starts.
  expect(lookedUpBeforeCopy.size).toBe(envelopes.length);
  expect(visited).toBe(model.sessions.size);
  expect(asidesOf(model.sessions.get(ids[2_999]!)!)).toHaveLength(0);
  expect(asidesOf(folded.sessions.get(ids[2_999]!)!)).toHaveLength(1);
  expect(asidesOf(folded.sessions.get(ids[3_000]!)!)).toHaveLength(0);
});
