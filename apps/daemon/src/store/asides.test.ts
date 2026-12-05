import { expect, test } from "bun:test";
import { join } from "node:path";
import { Effect } from "effect";
import { tempDir } from "../engine/testing.ts";
import { Asides } from "../aside/service.ts";
import { asides, commitAll, eventually, run, scripted, seed, statuses } from "../aside/testing.ts";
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
    Effect.gen(function* () {
      yield* seed();
      yield* commitAll([
        DomainEvent.cases.SessionCreated.make({
          session: agentSession({ id: other, harness: "codex", state: "idle" }),
        }),
      ]);
      const service = yield* Asides;

      yield* service.ask(sessionId, "one");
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
      yield* eventually(statuses, (s) => s[0] === "answered");
      yield* service.clear(sessionId);
      yield* service.ask(sessionId, "three");
      yield* eventually(asides, (all) => all.at(-1)?.entries[0]?.status === "answered");
    })
  );

  const restored = await run(
    { runner: fake.runner, filename },
    Effect.all({ first: questions(sessionId), second: questions(other) })
  );

  expect(restored.first).toEqual([["one:answered"], ["three:answered"]]);
  // Left answering by the first Daemon, so the restart failed it.
  expect(restored.second).toEqual([["two:failed"]]);
});

test("the startup replay copies the sessions map once, however many Aside events the log holds", () => {
  const record = (id: SessionId): SessionRecord => ({
    session: agentSession({ id }),
    titleLocked: false,
    turns: [],
    pending: new Map(),
    subagents: new Map(),
  });

  const ids = Array.from({ length: 20_000 }, (_, i) => SessionId.make(`s-${i}`));

  const model: ReadModel = {
    ...emptyModel,
    sessions: new Map(ids.map((id) => [id, record(id)])),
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

  const timed = (work: () => void) => {
    const start = performance.now();

    work();

    return performance.now() - start;
  };

  const oneCopy = Math.max(
    timed(() => void new Map(model.sessions)),
    0.5
  );

  let folded = model;

  const replay = timed(() => {
    folded = withLoggedAsides(model, envelopes);
  });

  expect(asidesOf(folded.sessions.get(ids[2_999]!)!)).toHaveLength(1);
  expect(asidesOf(folded.sessions.get(ids[3_000]!)!)).toHaveLength(0);
  // A copy per event would cost 3,000 copies of this map; one copy plus the folds costs a few.
  expect(replay / oneCopy).toBeLessThan(200);
});
