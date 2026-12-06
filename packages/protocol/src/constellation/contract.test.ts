import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { DomainEvent } from "../events.ts";
import { Turn } from "../domain.ts";
import { HostId, SessionId, TurnId } from "../ids.ts";
import { DaemonRpcDefinitions, DaemonRpcs } from "../rpc.ts";
import { ConstellationCommand } from "./commands.ts";
import {
  AttemptState,
  TaskState,
  AttemptId,
  CheckReceipt,
  Claim,
  Constellation,
  ConstellationId,
  ConstellationNotification,
  ConstellationQuestion,
  ConstellationSettings,
  ConstellationSummary,
  NotificationItem,
  OpenQuestion,
  waitsOnUser,
  constellationSummaryOf,
  HostResource,
  TaskDefinition,
} from "./domain.ts";
import { ConstellationEvent, ConstellationOutboxEntry, ResourceEvent } from "./events.ts";
import { harnessTriggered, TurnTrigger, watchTriggered } from "../turnTrigger.ts";
import { ConstellationPlan, ConstellationRpcs, ConstellationWorkerProgress } from "./rpc.ts";

const claim = Schema.decodeUnknownSync(Claim)({
  branch: "polaris/c/A1",
  head: "abc123",
  commits: ["abc123"],
  receipts: [],
  notDone: [],
  followups: [],
  questions: [],
  outsideArea: [],
  decisions: [],
  summary: "Implemented A1",
});

/** Decode stored JSON, as the event log and the wire hand it over. */
const decodePlan = Schema.decodeUnknownSync(Schema.fromJsonString(ConstellationCommand));

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DomainEvent));

const decodeTurn = Schema.decodeUnknownSync(Schema.fromJsonString(Turn));

describe("Constellation contract", () => {
  test("retired states are rejected at protocol and event boundaries", () => {
    expect(() => Schema.decodeUnknownSync(TaskState)("future")).toThrow();
    expect(() => Schema.decodeUnknownSync(TaskState)("settled_unverified")).toThrow();
    expect(() => Schema.decodeUnknownSync(AttemptState)("settled_unverified")).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(ConstellationEvent.cases.AttemptSettled)({
        constellationId: "c",
        revision: 1,
        attemptId: "a",
        attemptRevision: 1,
        outcome: "settled_unverified",
        reason: "No Claim",
      })
    ).toThrow();
  });

  test("the subgroup is mounted under DaemonRpcs with no role supplied by the caller", () => {
    for (const [tag, rpc] of ConstellationRpcs.requests) {
      expect(DaemonRpcDefinitions.requests.get(tag)).toBe(rpc);
      expect(DaemonRpcs.requests.get(tag)?.key).toBe(rpc.key);
    }

    const plan = Schema.decodeUnknownSync(ConstellationPlan.payloadSchema)({
      commandId: "cmd",
      constellationId: "c",
      operations: [],
    });

    expect(plan).toMatchObject({ resources: [] });
    expect(Object.keys(plan)).not.toContain("role");
    expect(Object.keys(plan)).not.toContain("_tag");
  });

  test("a progress report may leave out its counts", () => {
    expect(
      Schema.decodeUnknownSync(ConstellationWorkerProgress.payloadSchema)({
        commandId: "cmd",
        constellationId: "c",
        attemptId: "a",
        note: "Checking",
      })
    ).toMatchObject({ completed: null, total: null });
  });

  test("verified evidence points to a recorded item, while reported evidence is text", () => {
    expect(() =>
      Schema.decodeUnknownSync(CheckReceipt.cases.Verified)({ label: "tests", text: "passed" })
    ).toThrow();
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(CheckReceipt))(
        '{"_tag":"Reported","label":"tests","text":"passed"}'
      )
    ).toMatchObject({ exitCode: null });
  });

  test("every Constellation and resource tag belongs to the persisted DomainEvent codec", () => {
    for (const tag of [
      ...Object.keys(ConstellationEvent.cases),
      ...Object.keys(ResourceEvent.cases),
    ]) {
      expect(Object.keys(DomainEvent.cases)).toContain(tag);
    }
  });

  test("old Tasks and settings decode without Constellation fields", () => {
    expect(
      Schema.decodeUnknownSync(TaskDefinition)({
        id: "A1",
        title: "Protocol",
        kind: "task",
        brief: "Build",
      })
    ).toMatchObject({ deps: [], area: [], criteria: [], suggested: null, final: false });
    expect(Schema.decodeUnknownSync(ConstellationSettings)({})).toMatchObject({ defaults: null });
  });

  test("a graph, its listing and a start written before the Navigator still decode", () => {
    const listed = {
      id: "c",
      workspaceId: "w",
      hostId: "h",
      leadSessionId: "lead",
      name: "Navigator",
      state: "running",
      createdAt: "2026-12-01T00:00:00.000Z",
    };

    const stored = {
      ...listed,
      revision: 1,
      settings: {},
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      updatedAt: "2026-12-01T00:00:00.000Z",
    };

    const old = Schema.decodeUnknownSync(Constellation)(stored);

    expect(old.navigatorSessionId).toBeNull();
    expect(old.settings.navigator).toBeUndefined();
    expect(Schema.decodeUnknownSync(ConstellationSummary)(listed).navigatorSessionId).toBeNull();

    const watched = Schema.decodeUnknownSync(Constellation)({
      ...stored,
      navigatorSessionId: "navigator",
    });

    expect(constellationSummaryOf(watched).navigatorSessionId).toBe(SessionId.make("navigator"));
  });

  test("a start may carry the new Lead's brief, and an old start has none", () => {
    const plan = (start: string) =>
      decodePlan(`{"_tag":"Plan","constellationId":"c","start":${start},"operations":[]}`);

    const start = `"name":"Navigator","workspaceId":"w","leadSessionId":"lead"`;

    expect(plan(`{${start}}`)).not.toHaveProperty("start.brief");
    expect(
      plan(`{${start},"brief":"Start with the feed","settings":{"navigator":true}}`)
    ).toMatchObject({ start: { brief: "Start with the feed", settings: { navigator: true } } });
    expect(() => plan(`{${start},"brief":""}`)).toThrow();
  });

  test("an operator message says who sent it, and old ones say no one", () => {
    const sent = (by: string) =>
      decodeEvent(
        `{"_tag":"OperatorMessageSent","constellationId":"c","revision":2,"id":"m1","authority":"conversation","target":{"_tag":"Lead"},"text":"Ship it"${by}}`
      );

    expect(sent("")).toMatchObject({ by: null });
    expect(sent(`,"by":"lead"`)).toMatchObject({ by: "lead" });
    expect(sent(`,"by":"navigator"`)).toMatchObject({ by: "navigator" });
    expect(() => sent(`,"by":"worker"`)).toThrow();
  });

  test("the Navigator's events survive the persisted codec", () => {
    const codec = Schema.fromJsonString(DomainEvent);
    const graph = { constellationId: ConstellationId.make("c"), revision: 3 };
    const navigator = SessionId.make("navigator");

    const events = [
      ConstellationEvent.cases.NavigatorAttached.make({ ...graph, sessionId: navigator }),
      ConstellationEvent.cases.NavigatorReleased.make({
        ...graph,
        sessionId: navigator,
        reason: "archived",
      }),
      ConstellationEvent.cases.NavigatorWatched.make({
        ...graph,
        navigatorSessionId: navigator,
        turnId: TurnId.make("watch"),
        leadTurnIds: [TurnId.make("t1"), TurnId.make("t2")],
        steered: true,
      }),
      ConstellationEvent.cases.QuestionEscalated.make({
        ...graph,
        attemptId: AttemptId.make("a"),
        questionId: "q1",
      }),
    ];

    for (const event of events)
      expect(Schema.decodeSync(codec)(Schema.encodeSync(codec)(event))).toEqual(event);

    expect(() =>
      Schema.decodeUnknownSync(ConstellationEvent.cases.NavigatorReleased)({
        ...graph,
        sessionId: "navigator",
        reason: "handover",
      })
    ).toThrow();
  });

  test("a question's routing round-trips, and logs and snapshots older than it decode as unrouted", () => {
    const codec = Schema.fromJsonString(DomainEvent);

    const question = new ConstellationQuestion({
      id: "q1",
      to: "user",
      text: "Which base?",
      blocking: true,
    });

    const asked = (routedTo: "navigator" | "user" | null) =>
      ConstellationEvent.cases.NotificationQueued.make({
        constellationId: ConstellationId.make("c"),
        revision: 3,
        notification: new ConstellationNotification({
          id: "n",
          queuedAt: "2026-12-01T00:00:00.000Z",
          item: NotificationItem.cases.Question.make({
            attemptId: AttemptId.make("a"),
            question,
            routedTo,
          }),
        }),
      });

    for (const routedTo of ["navigator", "user", null] as const) {
      const event = asked(routedTo);
      const wire = Schema.encodeSync(codec)(event);

      expect(wire).toContain(`"routedTo":${JSON.stringify(routedTo)}`);
      expect(Schema.decodeSync(codec)(wire)).toEqual(event);
    }

    const old = decodeEvent(
      `{"_tag":"NotificationQueued","constellationId":"c","revision":3,"notification":{"id":"n","queuedAt":"2026-12-01T00:00:00.000Z","item":{"_tag":"Question","attemptId":"a","question":{"id":"q1","to":"user","text":"Which base?","blocking":true}}}}`
    );

    expect(old).toEqual(asked(null));

    const snapshot = Schema.decodeUnknownSync(Schema.fromJsonString(OpenQuestion))(
      `{"attemptId":"a","question":{"id":"q1","to":"user","text":"Which base?","blocking":true},"askedAt":"2026-12-01T00:00:00.000Z"}`
    );

    expect(snapshot.routedTo).toBeNull();

    const open = (to: "user" | "lead", routedTo: "navigator" | "user" | null) =>
      new OpenQuestion({
        attemptId: AttemptId.make("a"),
        question: new ConstellationQuestion({ id: "q1", to, text: "Which base?", blocking: true }),
        askedAt: "2026-12-01T00:00:00.000Z",
        routedTo,
      });

    expect(waitsOnUser(snapshot)).toBe(true);
    expect(waitsOnUser(open("user", "navigator"))).toBe(false);
    expect(waitsOnUser(open("user", "user"))).toBe(true);
    expect(waitsOnUser(open("lead", null))).toBe(false);
  });

  test("a Turn keeps its old trigger shape, and only a Harness trigger counts as its own", () => {
    const trigger = (field: string) =>
      decodeTurn(
        `{"id":"t","sessionId":"s","index":0,"prompt":"","attachments":[],"status":"working","checkpointBefore":null,"checkpointAfter":null,"startedAt":"2026-12-01T00:00:00.000Z","endedAt":null${field}}`
      ).trigger;

    const background = trigger(
      `,"trigger":{"_tag":"BackgroundTasksReported","tasks":[{"id":"b1","kind":"command"}]}`
    );

    const digest = trigger(`,"trigger":{"_tag":"ConstellationDigest","constellationId":"c"}`);

    const watch = trigger(
      `,"trigger":{"_tag":"WatchTurn","constellationId":"c","leadTurnIds":["t1"],"sinceRevision":4}`
    );

    const triggers = [trigger(""), background, digest, watch];

    expect(triggers[0]).toBeNull();
    expect(background).toEqual(
      TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [{ id: "b1", kind: "command" }] })
    );
    expect(triggers.map(harnessTriggered)).toEqual([false, true, false, false]);
    expect(triggers.map(watchTriggered)).toEqual([false, false, false, true]);
  });

  test("remote outboxes carry only worker commands", () => {
    const entry = new ConstellationOutboxEntry({
      id: "outbox:1",
      constellationId: ConstellationId.make("c"),
      ownerHostId: HostId.make("lead-host"),
      workerHostId: HostId.make("worker-host"),
      sessionId: SessionId.make("worker"),
      attemptId: AttemptId.make("a"),
      command: ConstellationCommand.cases.WorkerClaim.make({
        constellationId: ConstellationId.make("c"),
        attemptId: AttemptId.make("a"),
        claim,
      }),
    });

    expect(() =>
      Schema.decodeUnknownSync(ConstellationOutboxEntry)({
        ...Schema.encodeSync(ConstellationOutboxEntry)(entry),
        command: ConstellationCommand.cases.Plan.make({
          constellationId: ConstellationId.make("c"),
          operations: [],
        }),
      })
    ).toThrow();
  });

  test("a resource needs capacity", () => {
    expect(() =>
      HostResource.make({ hostId: HostId.make("h"), name: "bench", capacity: 0 })
    ).toThrow();
  });
});
