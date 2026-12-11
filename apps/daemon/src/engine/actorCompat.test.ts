import { expect, test } from "bun:test";
import {
  Actor,
  ScheduleId,
  ApprovalDecision,
  DomainEvent,
  EventEnvelope,
  LinkedDeviceId,
  RequestId,
  Sequence,
  SessionId,
  SessionStreamItem,
  Starter,
} from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { session } from "../push/push.testing.ts";
import { patchSession } from "../store/patch.ts";
import { actorSessionItemsFor } from "./actorCompat.ts";

const phone = Actor.cases.LinkedDevice.make({
  deviceId: LinkedDeviceId.make("dev_1"),
  name: "Phone",
});

const resolved = SessionStreamItem.cases.Event.make({
  envelope: new EventEnvelope({
    sequence: Sequence.make(3),
    occurredAt: "2026-10-27T00:00:00.000Z",
    commandId: null,
    event: DomainEvent.cases.ApprovalResolved.make({
      sessionId: SessionId.make("s1"),
      requestId: RequestId.make("r1"),
      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
      resolvedBy: "Phone",
      actor: phone,
    }),
  }),
});

/** What a Client from before Linked Devices decodes the Actor with. */
const OldActor = Schema.TaggedUnion({
  Client: {},
  Extension: { pairingId: Schema.String, name: Schema.String },
});

/** The approval's Actor as it goes on the wire. */
const encodeActor = Schema.encodeSync(Actor);

const actorIn = (item: SessionStreamItem): typeof Actor.Encoded | null | undefined => {
  if (
    !Predicate.isTagged(item, "Event") ||
    !Predicate.isTagged(item.envelope.event, "ApprovalResolved")
  )
    throw new Error("expected the approval event");
  const actor = item.envelope.event.actor;

  return actor == null ? actor : encodeActor(actor);
};

test("a Client without actor.linked-device reads a Linked Device's approval as a Client's", () => {
  const old = actorSessionItemsFor([]);

  if (old === null) throw new Error("expected a rewrite for an older Client");
  const actor = actorIn(old(resolved));

  expect(Schema.is(OldActor)(actor)).toBe(true);
  expect(actor).toEqual(encodeActor(Actor.cases.Client.make({})));
});

test("a Client with actor.linked-device sees the device", () => {
  const rewrite = actorSessionItemsFor(["actor.linked-device"]);

  if (rewrite === null) throw new Error("expected a rewrite: Teammates are still unknown to it");
  expect(actorIn(rewrite(resolved))).toEqual(encodeActor(phone));
  expect(
    actorSessionItemsFor([
      "actor.linked-device",
      "actor.teammate",
      "actor.remote-agent",
      "schedules",
    ])
  ).toBeNull();
});

const agent = { clientId: "https://claude.test/oauth/client.json", name: "Claude" };

const created = SessionStreamItem.cases.Event.make({
  envelope: new EventEnvelope({
    sequence: Sequence.make(4),
    occurredAt: "2026-12-05T00:00:00.000Z",
    commandId: null,
    event: DomainEvent.cases.SessionCreated.make({
      session: patchSession(session, { starter: Starter.cases.RemoteAgent.make(agent) }),
      actor: Actor.cases.RemoteAgent.make(agent),
      starter: Starter.cases.RemoteAgent.make(agent),
    }),
  }),
});

const createdIn = (item: SessionStreamItem) => {
  if (
    !Predicate.isTagged(item, "Event") ||
    !Predicate.isTagged(item.envelope.event, "SessionCreated")
  )
    throw new Error("expected the created event");
  const event = item.envelope.event;

  return { actor: event.actor?._tag, starter: event.starter._tag, of: event.session.starter._tag };
};

test("a Client without actor.remote-agent reads a Remote Agent's session as started by the user", () => {
  const old = actorSessionItemsFor(["actor.linked-device", "actor.teammate"]);

  if (old === null) throw new Error("expected a rewrite: Remote Agents are unknown to it");
  expect(createdIn(old(created))).toEqual({ actor: "Client", starter: "User", of: "User" });
});

test("a Client with actor.remote-agent sees who started it", () => {
  const rewrite = actorSessionItemsFor(["actor.linked-device", "actor.remote-agent"]);

  if (rewrite === null) throw new Error("expected a rewrite: Teammates are unknown to it");
  expect(createdIn(rewrite(created))).toEqual({
    actor: "RemoteAgent",
    starter: "RemoteAgent",
    of: "RemoteAgent",
  });
});

const firing = {
  scheduleId: ScheduleId.make("sch-1"),
  scheduledFor: "2026-12-10T20:00:00.000Z",
};

const scheduleStarter = Starter.cases.Schedule.make({ scheduleId: firing.scheduleId });

const scheduled = SessionStreamItem.cases.Event.make({
  envelope: new EventEnvelope({
    sequence: Sequence.make(5),
    occurredAt: "2026-12-10T20:00:00.000Z",
    commandId: null,
    event: DomainEvent.cases.SessionCreated.make({
      session: patchSession(session, { starter: scheduleStarter }),
      actor: Actor.cases.Schedule.make(firing),
      starter: scheduleStarter,
    }),
  }),
});

test("a Client that knows every other actor but not schedules reads a firing as the user's", () => {
  const old = actorSessionItemsFor(["actor.linked-device", "actor.teammate", "actor.remote-agent"]);

  if (old === null) throw new Error("expected a rewrite: Schedules are unknown to it");
  expect(createdIn(old(scheduled))).toEqual({ actor: "Client", starter: "User", of: "User" });
});
