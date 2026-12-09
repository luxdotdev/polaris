import { expect, test } from "bun:test";
import { join } from "node:path";
import { CommandId, DomainEvent, SetConstellationStateAction, TurnItem } from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, HOST } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationSessionEffects } from "./inputs.ts";
import { finish, send, signal, world } from "./testing.ts";
import { deliverWatch } from "./watchTurn.ts";

const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

const commandId = () => CommandId.make(crypto.randomUUID());

const finalText = "The final import verification passed.";

const deliver = deliverWatch(CID, undefined).pipe(Effect.provideService(ConstellationOwner, HOST));

const endLead = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;

  const turn = (yield* store.model).sessions
    .get(LEAD)
    ?.turns.find((turn) => turn.status === "working");

  if (turn === undefined) throw new Error("The Lead has no working Turn");
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });
  yield* finish(LEAD, "completed", yield* now);

  return turn.id;
});

test("a final Watch retains the Lead digest after a post-release steer receipt and SQLite reload", async () => {
  const dir = newTempDir("watch-release-steer-reload-");
  const file = join(dir, "state.sqlite");

  try {
    const before = await world(file).run(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.now());
        yield* seed;
        const graphs = yield* Constellations;
        const store = yield* EventStore;
        const effects = yield* ConstellationSessionEffects;
        yield* graphs.command(navigator, commandId(), start());
        yield* send(NAV, "Keep the Navigator Turn open");
        yield* signal(NAV, { type: "harness.opened" });
        const covered = yield* endLead("The first import ran.");
        yield* TestClock.adjust(30 * 60_000);

        let uncovered: typeof covered | undefined;

        const mark = yield* deliver.pipe(
          Effect.provideService(ConstellationSessionEffects, {
            ...effects,
            steer: () =>
              Effect.gen(function* () {
                yield* send(LEAD, "Finish the latest work");
                uncovered = yield* endLead(finalText);

                for (const action of [
                  SetConstellationStateAction.cases.Resume.make({}),
                  SetConstellationStateAction.cases.Complete.make({}),
                ]) {
                  yield* graphs.command(
                    { kind: "user" },
                    commandId(),
                    C.SetState.make({
                      constellationId: CID,
                      action,
                    })
                  );
                }

                return true;
              }).pipe(Effect.provideService(EventStore, store), Effect.orDie),
          })
        );

        if (uncovered === undefined) throw new Error("The Harness never received the steer");
        expect(mark).not.toBeNull();
        const { constellations, sequence } = yield* store.model;
        const graph = constellations.get(CID);
        expect(graph?.graph.state).toBe("completed");

        const releaseAndSteers = (yield* store.readConstellationEvents({
          constellationId: CID,
          after: 0,
          upTo: sequence,
        }))
          .map(({ event }) => event)
          .filter(
            (event) =>
              DomainEvent.guards.NavigatorReleased(event) ||
              DomainEvent.guards.NavigatorWatched(event)
          );

        const releases = releaseAndSteers.filter(DomainEvent.guards.NavigatorReleased);
        expect(releases).toHaveLength(1);
        expect(releases[0]?.finalWatch).toBe(true);
        expect(graph?.watch?.final?.sessionId).toBe(NAV);
        expect(graph?.watch?.watched.has(covered)).toBe(true);
        expect([...(graph?.watch?.pending?.keys() ?? [])]).toEqual([uncovered]);
        expect(
          releaseAndSteers.map((event) =>
            DomainEvent.guards.NavigatorReleased(event) ? "release" : (event.phase ?? "accepted")
          )
        ).toEqual(["prepared", "release", "accepted"]);

        return { at: yield* Clock.currentTimeMillis, uncovered };
      })
    );

    const restarted = world(file);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(before.at + 1000);
        const store = yield* EventStore;
        const loaded = yield* store.model;
        const final = loaded.constellations.get(CID)?.watch?.final;

        const newerTurnItems = yield* store.readTurnItems({
          turnIds: [before.uncovered],
          upTo: loaded.sequence,
        });

        const messages = newerTurnItems
          .get(before.uncovered)
          ?.filter(TurnItem.guards.AssistantMessage);

        expect(messages?.map((item) => item.text)).toContain(finalText);
        yield* finish(NAV, "completed", yield* now);
        yield* deliver;
        expect(final?.sessionId).toBe(NAV);
        expect(restarted.turns.at(-1)?.trigger).toMatchObject({
          final: true,
          leadTurnIds: [before.uncovered],
        });
        expect(restarted.prompts.at(-1)).toContain(finalText);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});
