import { expect, test } from "bun:test";
import {
  DomainEvent,
  MessageTarget,
  PlanOperation,
  SetConstellationStateAction,
  watchTriggered,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, C, CID, task } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { leadDismissedLog } from "../../vulnerabilities/leadDismissed.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, world } from "./testing.ts";
import { clock, commandId, LEAD, leadEnds, NAV, navigated, record, user } from "./watch.testing.ts";
import { WATCH_PROMPT_BYTES } from "./watchPage.ts";

const complete = Effect.gen(function* () {
  for (const action of [
    SetConstellationStateAction.cases.Resume.make({}),
    SetConstellationStateAction.cases.Complete.make({}),
  ])
    yield* (yield* Constellations).command(
      user,
      commandId(),
      C.SetState.make({ constellationId: CID, action })
    );
});

const dismissOne = (note: string) =>
  Effect.gen(function* () {
    const { workspaceId } = (yield* record).graph;
    const store = yield* EventStore;

    yield* store.commit({
      commandId: null,
      decide: () => Effect.succeed(leadDismissedLog(workspaceId, CID, LEAD, [note])),
    });
  });

test("the Navigator's final Watch Turn lists the Lead's dismissals with the completion", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* leadEnds("Nothing left to do.");
      yield* delivery.flush();
      yield* dismissOne("The driver binds the term.");
      yield* complete;
      yield* delivery.flush();

      const [final] = w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

      expect(final?.prompt).toContain("Dismissed by the lead, not the user (1):");
      expect(final?.prompt).toContain('V-1 (High, False positive): "The driver binds the term."');
    })
  );
});

test("V-377: a multi-page Navigator final Watch lists the Lead's dismissals on the final page", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const graphs = yield* Constellations;
      yield* graphs.command(
        user,
        commandId(),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Resume.make({}),
        })
      );

      // Fill more than WATCH_PROMPT_BYTES of pending Navigator signals so final delivery pages.
      const target = MessageTarget.cases.Navigator.make({});

      for (let i = 0; i < 24; i++)
        yield* graphs.command(
          { kind: "session", sessionId: LEAD },
          commandId(),
          C.Message.make({
            constellationId: CID,
            target,
            text: `Update ${i}: ${'茶"'.repeat(1_400)}`,
          })
        );

      yield* dismissOne("Validated by the upstream gateway.");
      yield* graphs.command(
        user,
        commandId(),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Complete.make({}),
        })
      );

      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* delivery.flush();

      const page1 = w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

      expect(page1).toHaveLength(1);
      expect(watchTriggered(page1[0]!.trigger) && page1[0]!.trigger.final).toBeUndefined();
      expect(Buffer.byteLength(JSON.stringify(page1[0]!.prompt))).toBeLessThanOrEqual(
        WATCH_PROMPT_BYTES
      );

      yield* finish(NAV, "completed", yield* clock);
      yield* delivery.flush();

      const pages = w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));
      const final = pages.at(-1)!;

      expect(pages.length).toBeGreaterThanOrEqual(2);
      expect(watchTriggered(final.trigger) && final.trigger.final).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(final.prompt))).toBeLessThanOrEqual(
        WATCH_PROMPT_BYTES
      );
      expect(final.prompt).toContain("Dismissed by the lead, not the user (1):");
      expect(final.prompt).toContain(
        'V-1 (High, False positive): "Validated by the upstream gateway."'
      );
    })
  );
});

test("V-377: a clipped single-page Navigator final Watch still lists the Lead's dismissals", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const graphs = yield* Constellations;
      yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        C.Plan.make({
          constellationId: CID,
          operations: [PlanOperation.cases.Add.make({ task: task(A) })],
        })
      );

      // Commit enough graph history to exceed WATCH_PROMPT_BYTES before completion.
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: (model) => {
          const base = model.constellations.get(CID)!.graph.revision;

          return Effect.succeed(
            Array.from({ length: 420 }, (_, i) =>
              DomainEvent.cases.LogbookNoted.make({
                constellationId: CID,
                revision: base + i + 1,
                id: `note-${i}`,
                taskId: A,
                attemptId: null,
                author: "lead",
                text: `Progress checkpoint ${i}: ${"x".repeat(320)}`,
              })
            )
          );
        },
      });

      yield* dismissOne("Not reachable on the public listener.");
      yield* complete;

      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* delivery.flush();

      const pages = w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

      expect(pages).toHaveLength(1);
      const final = pages[0]!;

      expect(watchTriggered(final.trigger) && final.trigger.final).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(final.prompt))).toBeLessThanOrEqual(
        WATCH_PROMPT_BYTES
      );
      expect(final.prompt).toContain("Dismissed by the lead, not the user (1):");
      expect(final.prompt).toContain(
        'V-1 (High, False positive): "Not reachable on the public listener."'
      );
    })
  );
});
