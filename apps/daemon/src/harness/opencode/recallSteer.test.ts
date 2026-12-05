/** Taking a steer back on OpenCode (ENG-1135): cancelled in its inbox, or already delivered. */
import { afterEach, expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { events as eventsFor } from "./testing/events.ts";
import {
  FAKE_SESSION_ID,
  type Harness,
  inboxIdOf,
  ofTag,
  stopFakes,
  turnInput,
  withSession,
} from "./testing/FakeServer.ts";

const ev = eventsFor(FAKE_SESSION_ID);

const BASE = `/api/session/${FAKE_SESSION_ID}`;

afterEach(stopFakes);

const isSteer = (event: HarnessEvent) =>
  HarnessEvent.$is("ItemCompleted")(event) && TurnItem.guards.UserMessage(event.item);

const steersShown = (events: ReadonlyArray<HarnessEvent>) =>
  ofTag(events, "ItemCompleted").flatMap((e) => (isSteer(e) ? [e.item] : []));

/** A Turn in flight, steered once as `steer-1`; resolves the inbox id the steer was sent under. */
const steered = ({ session, emit, fake }: Harness) =>
  Effect.gen(function* () {
    yield* session.sendTurn(turnInput("turn-1", "start"));
    emit(ev.started());
    yield* session.steer("use tabs", [], "steer-1");

    return inboxIdOf(fake.sent(`POST ${BASE}/prompt`)[1]?.body);
  });

test("a steer still in OpenCode's inbox is withdrawn and never shows in the Turn", async () => {
  const { result, events } = await withSession((h) =>
    Effect.gen(function* () {
      const inboxId = yield* steered(h);
      const recall = yield* Effect.forkChild(h.session.recallSteer!("steer-1"));

      yield* h.until(
        () => h.fake.sent(`DELETE ${BASE}/inbox/${inboxId}`).length === 1,
        "the cancel"
      );
      h.emit(ev.cancelled(inboxId));
      const withdrawn = yield* Fiber.join(recall);

      h.emit(ev.text("msg_a1", "ok"), ev.succeeded());
      yield* h.waitFor("TurnEnded");

      return withdrawn;
    })
  );

  expect(result).toBe(true);
  expect(steersShown(events)).toEqual([]);
});

test("a steer OpenCode delivers despite the cancel is taken in, and shows where it was read", async () => {
  const { result, events } = await withSession((h) =>
    Effect.gen(function* () {
      const inboxId = yield* steered(h);
      const recall = yield* Effect.forkChild(h.session.recallSteer!("steer-1"));

      yield* h.until(
        () => h.fake.sent(`DELETE ${BASE}/inbox/${inboxId}`).length === 1,
        "the cancel"
      );
      h.emit(ev.delivered(inboxId));
      const outcome = yield* Fiber.join(recall);

      h.emit(ev.text("msg_a1", "ok"), ev.succeeded());
      yield* h.waitFor("TurnEnded");

      return { outcome, inboxId };
    })
  );

  expect(result.outcome).toBe(false);
  expect(steersShown(events)).toMatchObject([{ id: `steer:${result.inboxId}`, text: "use tabs" }]);
  expect(events.findIndex(HarnessEvent.$is("TurnEnded"))).toBeGreaterThan(
    events.findIndex(isSteer)
  );
});

test("a steer already delivered is taken in without asking OpenCode", async () => {
  const { result, fake } = await withSession((h) =>
    Effect.gen(function* () {
      const inboxId = yield* steered(h);

      h.emit(ev.delivered(inboxId));
      yield* h.waitFor("ItemCompleted", isSteer);

      return {
        inboxId,
        known: yield* h.session.recallSteer!("steer-1"),
        unknown: yield* h.session.recallSteer!("steer-unknown"),
      };
    })
  );

  expect(result).toMatchObject({ known: false, unknown: false });
  expect(fake.sent(`DELETE ${BASE}/inbox/${result.inboxId}`)).toEqual([]);
});

test("a steer OpenCode never reports delivered still shows when its Turn ends", async () => {
  const { events } = await withSession((h) =>
    Effect.gen(function* () {
      yield* steered(h);
      h.emit(ev.text("msg_a1", "ok"), ev.succeeded());
      yield* h.waitFor("TurnEnded");
    })
  );

  expect(steersShown(events)).toMatchObject([{ text: "use tabs" }]);
});
