import { expect, test } from "bun:test";
import { SetConstellationStateAction, watchTriggered } from "@polaris/protocol";
import { Effect } from "effect";
import { C, CID } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { leadDismissedLog } from "../../vulnerabilities/leadDismissed.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { world } from "./testing.ts";
import { commandId, LEAD, leadEnds, NAV, navigated, record, user } from "./watch.testing.ts";

test("the Navigator's final Watch Turn lists the Lead's dismissals with the completion", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* leadEnds("Nothing left to do.");
      yield* delivery.flush();
      const { workspaceId } = (yield* record).graph;
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed(leadDismissedLog(workspaceId, CID, LEAD, ["The driver binds the term."])),
      });

      for (const action of [
        SetConstellationStateAction.cases.Resume.make({}),
        SetConstellationStateAction.cases.Complete.make({}),
      ])
        yield* (yield* Constellations).command(
          user,
          commandId(),
          C.SetState.make({ constellationId: CID, action })
        );
      yield* delivery.flush();

      const [final] = w.turns.filter((t) => t.sessionId === NAV && watchTriggered(t.trigger));

      expect(final?.prompt).toContain("Dismissed by the lead, not the user (1):");
      expect(final?.prompt).toContain('V-1 (High, False positive): "The driver binds the term."');
    })
  );
});
