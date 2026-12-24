/**
 * V-408 (ENG-1416): `sessionTools.transcript` and `read_worker` apply the same paired-Sweep rule
 * as `read_history`, so a running pair never reads its sibling pair's Turns.
 */
import { expect, test } from "bun:test";
import {
  ConstellationEvent,
  ConstellationResult,
  DomainEvent,
  type SessionId,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { finish, send } from "../../constellation/delivery/testing.ts";
import { ONE, sweepingEvents, TWO } from "../../constellation/sweeps/testing.ts";
import { CID, LEAD, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { fixtureSession } from "../../vulnerabilities/service.testing.ts";
import { McpBinding } from "../binding.ts";
import { fakeCommands } from "../testing.ts";
import { attachSessionTools, constellationTools } from "../tools/index.ts";
import { HistoryOutcome, sessionTools } from "./index.ts";

const SECRET = "CONFIDENTIAL SIBLING TURN: SQL injection in src/secret.ts";

const readOne = { turns: 2, since: null };

const json = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const run = <A, E>(effect: Effect.Effect<A, E, EventStore>) =>
  Effect.runPromise(effect.pipe(Effect.provide(EventStore.layerSqlite(":memory:"))));

/** SR's two pairs sweeping, TWO with a Turn holding an unpublished finding. */
const pairedWorld = Effect.gen(function* () {
  const store = yield* EventStore;

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        ...[ONE, TWO, LEAD].map((id) =>
          DomainEvent.cases.SessionCreated.make({
            session: fixtureSession(id, WS, "claude", null, { cwd: "/code", worktreeId: null }),
          })
        ),
        ...sweepingEvents(),
      ]),
  });

  yield* send(TWO, "Sweep apps/api");
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.map(store.model, (model) => [
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: TWO,
          turnId: model.sessions.get(TWO)!.turns.at(-1)!.id,
          item: TurnItem.cases.AssistantMessage.make({ id: "r1", text: SECRET, startedAt: null }),
          subagentId: null,
        }),
      ]),
  });
  yield* finish(TWO);

  return store;
});

/** The user stops the Constellation, so no Round runs. */
const settle = (store: EventStore["Service"]) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.map(store.model, (model) => [
        ConstellationEvent.cases.ConstellationStateChanged.make({
          constellationId: CID,
          revision: model.constellations.get(CID)!.graph.revision + 1,
          state: "archived",
        }),
      ]),
  });

test("sessionTools.transcript withholds a sibling pair's Turns as read_history does", () =>
  run(
    Effect.gen(function* () {
      const store = yield* pairedWorld;
      const tools = sessionTools(store);
      const history = yield* tools.readHistory(ONE, { session: TWO, ...readOne });
      const transcript = yield* tools.transcript(ONE, TWO, readOne);

      expect(history).toEqual(HistoryOutcome.Withheld({ reference: TWO, review: "SR" }));
      expect(transcript).toEqual(HistoryOutcome.Withheld({ reference: TWO, review: "SR" }));

      // The Lead reads a pair's Turns once the Round settles, not before (V-403).
      expect(yield* tools.transcript(LEAD, TWO, readOne)).toEqual(history);

      // Whichever Turns are asked for, the answer never says how many there are.
      for (const page of [
        { turns: 10, since: 1 },
        { turns: 1, since: 2 },
        { turns: 1, since: 99 },
      ])
        expect(yield* tools.transcript(LEAD, TWO, page)).toEqual(history);

      yield* settle(store);
      const lead = yield* tools.transcript(LEAD, TWO, readOne);

      expect(HistoryOutcome.$is("Text")(lead) && lead.text).toContain(SECRET);
    })
  ));

test("sessions lists a running pair by its state, under no title its Turns gave it (V-403)", () =>
  run(
    Effect.gen(function* () {
      const store = yield* pairedWorld;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionRenamed.make({ sessionId: TWO, title: SECRET }),
          ]),
      });

      const listed = (query: string | null) =>
        sessionTools(store).listSessions(LEAD, { scope: "workspace", query, limit: 10 });

      const all = yield* listed(null);
      const searched = yield* listed("injection");

      expect(HistoryOutcome.$is("Text")(all) && all.text).toContain(
        `${TWO} · "Paired Sweep for SR" · claude · idle`
      );
      expect(HistoryOutcome.$is("Text")(searched) && searched.text).toStartWith("0 sessions");
    })
  ));

/** `read_worker { task }` as a Lead seated in `caller`, over the real session tools. */
const readWorker = (store: EventStore["Service"], caller: SessionId, worker: SessionId) =>
  Effect.gen(function* () {
    const graph = (yield* store.model).constellations.get(CID)!.graph;
    const attempt = graph.attempts.find((a) => a.sessionId === worker)!;

    const commands = {
      ...fakeCommands().commands,
      status: () =>
        Effect.succeed(
          new ConstellationResult({
            summary: "Status.",
            next: "Wait.",
            revision: graph.revision,
            sequence: null,
            constellation: graph,
          })
        ),
      resolve: () => Effect.succeed(attempt.id),
    };

    attachSessionTools(commands, sessionTools(store));

    const binding = McpBinding.cases.Lead.make({ sessionId: caller, constellationId: CID });
    const tool = constellationTools(binding, commands).find((t) => t.name === "read_worker")!;
    const result = yield* Effect.promise(() => tool.call(json(JSON.stringify({ task: "SR-2" }))));

    return { isError: result.isError === true, text: result.content[0]?.text ?? "" };
  });

test("read_worker answers a Lead that is also a running pair E-SWEEP-INDEPENDENT for its sibling", () =>
  run(
    Effect.gen(function* () {
      const store = yield* pairedWorld;
      const asPair = yield* readWorker(store, ONE, TWO);
      const history = yield* sessionTools(store).readHistory(ONE, { session: TWO, ...readOne });

      expect(asPair.isError).toBe(true);
      expect(asPair.text).toStartWith("E-SWEEP-INDEPENDENT");
      expect(asPair.text).toContain(`"${TWO}" is not yours to read while SR's paired Sweeps run`);
      expect(asPair.text).not.toContain(SECRET);
      expect(HistoryOutcome.$is("Withheld")(history)).toBe(true);

      const asLead = yield* readWorker(store, LEAD, TWO);

      expect(asLead).toEqual(asPair);
      yield* settle(store);
      const settled = yield* readWorker(store, LEAD, TWO);

      expect(settled.isError).toBe(false);
      expect(settled.text).toContain(SECRET);
    })
  ));
