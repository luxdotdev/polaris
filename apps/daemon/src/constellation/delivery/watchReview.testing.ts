import {
  DomainEvent,
  MessageTarget,
  PlanOperation,
  TurnItem,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { A, C, CID, task } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commandId, LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import type { world } from "./testing.ts";

export const lead = { kind: "session" as const, sessionId: LEAD };

export const user = { kind: "user" as const };

export const now = Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms).toISOString()));

export const kickoff = Effect.gen(function* () {
  yield* TestClock.setTime(Date.now());
  yield* seed;
  yield* (yield* Constellations).command(navigator, commandId("start"), start());
});

export const plan = (by: typeof lead | typeof user) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(
      by,
      commandId("plan"),
      C.Plan.make({
        constellationId: CID,
        operations: [PlanOperation.cases.Add.make({ task: task(A) })],
      })
    )
  );

export const message = (by: typeof lead | typeof navigator, target: MessageTarget, text: string) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(by, commandId(text), C.Message.make({ constellationId: CID, target, text }))
  );

export const leadSays = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)?.turns.find((t) => t.status === "working");

  if (turn === undefined) throw new Error("No working Lead Turn");
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: "lead-reply", text }),
        }),
      ]),
  });

  return turn.id;
});

export const watches = (w: ReturnType<typeof world>) =>
  w.turns.filter((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger));

export const advance = Effect.fnUntraced(function* (ms: number) {
  const delivery = yield* ConstellationDelivery;
  yield* delivery.flush();
  yield* TestClock.adjust(ms);
  yield* delivery.flush();
});
