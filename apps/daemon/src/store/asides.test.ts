import { expect, test } from "bun:test";
import { join } from "node:path";
import { Effect } from "effect";
import { tempDir } from "../engine/testing.ts";
import { Asides } from "../aside/service.ts";
import { asides, commitAll, eventually, run, scripted, seed, statuses } from "../aside/testing.ts";
import { agentSession, sessionId } from "../suggestedReply/testing.ts";
import { AsideAnswerer, AsideEntryId, AsideId, DomainEvent, SessionId } from "@polaris/protocol";
import { asidesOf } from "./asides.ts";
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
