import { expect, test } from "bun:test";
import { CommandId, SetConstellationStateAction } from "@polaris/protocol";
import { Effect } from "effect";
import { C, CID } from "../../engine/constellation.testing.ts";
import { NOTIFY_INTERVAL_MS, notifier, NotifyOutcome } from "../../mcp/sessions/notify.ts";
import { EventStore } from "../../store/EventStore.ts";
import { NAV } from "../navigator/navigator.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, send, world } from "./testing.ts";
import { kickoff, now, user, watches } from "./watchReview.testing.ts";

test("a final Watch notice retried in a later Turn is not sent again", async () => {
  const w = world();
  const input = { title: "Build complete", body: "The work is done." };

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* (yield* ConstellationDelivery).start();

      const actions = SetConstellationStateAction.cases;

      for (const action of [actions.Resume.make({}), actions.Complete.make({})])
        yield* (yield* Constellations).command(
          user,
          CommandId.make(crypto.randomUUID()),
          C.SetState.make({ constellationId: CID, action })
        );

      yield* (yield* ConstellationDelivery).flush();
      expect(watches(w)).toHaveLength(1);
      const store = yield* EventStore;
      const notices = notifier(store, () => 0);
      const [first, repeated] = [CommandId.make("first"), CommandId.make("repeated")];
      expect(yield* notices.notify(NAV, input, first)).toEqual(NotifyOutcome.Sent());
      expect(yield* notices.notify(NAV, input, repeated)).toEqual(NotifyOutcome.AlreadySent());
      yield* finish(NAV, "completed", yield* now);
      yield* send(NAV, "One more thing.");
      // Past the interval and a restart, only the receipts hide a repeat.
      const later = notifier(store, () => NOTIFY_INTERVAL_MS * 2);

      for (const requestId of [first, repeated])
        expect(yield* later.notify(NAV, input, requestId)).toEqual(NotifyOutcome.AlreadySent());

      expect(yield* later.notify(NAV, input, CommandId.make("other"))).toEqual(
        NotifyOutcome.Sent()
      );
    })
  );
});
