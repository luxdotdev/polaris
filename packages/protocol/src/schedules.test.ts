import { describe, expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { decideDeviceAccess } from "./deviceGrants.ts";
import { DomainEvent } from "./events.ts";
import { accessFor } from "./grants.ts";
import { ScheduleId, ScheduleShortId } from "./ids.ts";
import { rpcAllowed } from "./rpcCapabilities.ts";
import { DaemonRpcs } from "./rpc.ts";
import { PairExtension } from "./extensions.ts";
import {
  CronExpression,
  ReadScheduleTime,
  SCHEDULE_AGENT_LIMIT_KEY,
  SCHEDULE_ERROR_CODES,
  SCHEDULE_EVENT_TAGS,
  SCHEDULE_TIME_READER_KEY,
  Schedule,
  ScheduleAgentLimit,
  ScheduleChangeInput,
  ScheduleCreateInput,
  ScheduleFiringOutcome,
  ScheduleHandoff,
  ScheduleLimit,
  ScheduleRpcs,
  ScheduleRule,
  ScheduleTimeInvalid,
  ScheduleTimeReaderSetting,
  ScheduleTimeReading,
  ScheduleTimeZone,
  ScheduleTooOften,
  ScheduleUnknown,
} from "./schedules.ts";
import { SessionGrantKind, Starter, starterFor } from "./sessionGrants.ts";
import { describeSetting } from "./settings.ts";
import { decideUserAccess } from "./userAccess.ts";

type Wire = Readonly<Record<string, Schema.Json>>;

/** A JSON object as it is written on the wire, so no fixture is built with the code under test. */
const wire = (text: string): Wire =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))(text);

/** Decodes wire JSON and encodes it back: a renamed, dropped or loosened field shows up. */
const survives = (schema: Schema.Codec<unknown>, value: Schema.Json) => {
  const codec = Schema.toCodecJson(schema);
  const strict = { onExcessProperty: "error" } as const;

  return Schema.encodeSync(codec)(Schema.decodeUnknownSync(codec, strict)(value));
};

const refuses = (schema: Schema.Codec<unknown>, value: Schema.Json) =>
  Option.isNone(Schema.decodeUnknownOption(schema)(value));

const newSession = wire(`{
  "_tag": "NewSession",
  "start": {
    "harness": "claude",
    "model": "claude-opus-5-5",
    "effort": "high",
    "permissionMode": "auto-edits",
    "placement": { "_tag": "NewWorktree", "baseRef": "main" }
  }
}`);

const farWorktree = wire(`{
  "_tag": "NewSession",
  "start": {
    "harness": "claude",
    "model": null,
    "effort": null,
    "permissionMode": "supervised",
    "placement": { "_tag": "ExistingWorktree", "path": "/${"p".repeat(4096)}" }
  }
}`);

const sundays = wire(`{ "_tag": "Cron", "expression": "0 12 * * 0" }`);

const repeating = wire(`{
  "id": "0d2c7f0e",
  "shortId": "s3",
  "workspaceId": "w-webapp",
  "message": "Triage the new issues",
  "rule": { "_tag": "Cron", "expression": "0 12 * * 0" },
  "zone": "America/New_York",
  "graceSeconds": 3600,
  "endsAt": "2027-06-01T00:00:00.000Z",
  "target": ${JSON.stringify(newSession)},
  "creator": { "_tag": "User" },
  "chain": [],
  "authority": { "_tag": "User" },
  "state": "active",
  "pauseReason": null,
  "nextFiringAt": "2026-12-13T17:00:00.000Z",
  "lastFiring": {
    "firingId": "automatic:previous-sunday",
    "scheduledFor": "2026-12-06T17:00:00.000Z",
    "at": "2026-12-06T17:40:00.000Z",
    "manual": false,
    "missed": 2,
    "outcome": { "_tag": "Fired", "sessionId": "fired-session", "turnId": "fired-turn" }
  },
  "consecutiveFailures": 0,
  "createdAt": "2026-12-01T09:00:00.000Z",
  "pending": []
}`);

/** An agent's one-off into its own session, paused after its target was archived. */
const ownSession = wire(`{
  "id": "9b1a44c2",
  "shortId": "s4",
  "workspaceId": "w-webapp",
  "message": "Check the deploy",
  "rule": { "_tag": "Once", "at": "2026-12-10T20:00:00.000Z" },
  "zone": "Europe/Berlin",
  "graceSeconds": null,
  "endsAt": null,
  "target": { "_tag": "OwnSession", "sessionId": "maker" },
  "creator": { "_tag": "AgentSession", "sessionId": "maker" },
  "chain": ["maker", "makers-starter"],
  "authority": {
    "_tag": "Agent",
    "grant": ["read", "comment", "schedule"],
    "held": "workspace",
    "permissionMode": "supervised"
  },
  "state": "paused",
  "pauseReason": "target",
  "nextFiringAt": null,
  "lastFiring": {
    "scheduledFor": "2026-12-10T20:00:00.000Z",
    "at": "2026-12-10T20:00:01.000Z",
    "manual": false,
    "missed": 0,
    "outcome": { "_tag": "Failed", "reason": "target", "detail": "The session was archived." }
  },
  "consecutiveFailures": 1,
  "createdAt": "2026-12-10T19:00:00.000Z",
  "pending": [
    {
      "scheduledFor": "2026-12-10T20:00:00.000Z",
      "manual": false,
      "missed": 0,
      "sessionId": "maker",
      "turnId": "scheduled-turn",
      "retried": true
    }
  ]
}`);

const skipped = wire(`{
  "scheduledFor": "2026-12-06T17:00:00.000Z",
  "at": "2026-12-06T17:00:02.000Z",
  "manual": false,
  "missed": 0,
  "outcome": { "_tag": "Skipped", "reason": "overlap" }
}`);

const reviewCheckout = wire(`{
  "_tag": "NewSession",
  "start": {
    "harness": "claude",
    "model": null,
    "effort": null,
    "permissionMode": "supervised",
    "placement": { "_tag": "ReviewCheckout", "checkoutId": "c" }
  }
}`);

describe("the Schedule wire shape", () => {
  test.each([
    ["a repeating Schedule that starts a session", repeating],
    ["an agent's one-off into its own session", ownSession],
    [
      "a Schedule whose last firing was skipped",
      { ...repeating, lastFiring: skipped, lastAutomaticAt: "2026-11-29T17:00:00.000Z" },
    ],
  ])("%s survives the wire unchanged", (_, value) => {
    expect(survives(Schedule, value)).toEqual(value);
  });

  test("a pending own-session admission keeps its original message and explicit null placement", () => {
    const admitted = {
      ...ownSession,
      pending: [
        {
          firingId: "run-now",
          message: "The message before the edit",
          placement: null,
          scheduledFor: "2026-12-10T20:00:00.000Z",
          manual: true,
          missed: 0,
          sessionId: "maker",
          turnId: "scheduled-turn",
          retried: false,
        },
      ],
    };

    expect(survives(Schedule, admitted)).toEqual(admitted);
  });

  test("a Schedule from a Host before handoffs has none pending", () => {
    const { pending: _, ...older } = repeating;

    expect(Schema.decodeUnknownSync(Schedule)(older).pending).toEqual([]);
  });

  test.each([
    ["a state it doesn't know", { state: "cancelled" }],
    ["a negative grace period", { graceSeconds: -1 }],
    ["a short id that isn't s<n>", { shortId: "3" }],
    ["an empty message", { message: "" }],
    ["a Review Checkout as placement", { target: reviewCheckout }],
  ])("refuses %s", (_, change) => {
    expect(refuses(Schedule, { ...repeating, ...change })).toBe(true);
  });
});

describe("rules and zones", () => {
  test.each(["0 12 * * 0", "*/5 * * * *", "30 8 1,15 * 1-5"])("reads the cron %s", (expression) => {
    expect(refuses(CronExpression, expression)).toBe(false);
    expect(refuses(ScheduleRule, { ...sundays, expression })).toBe(false);
  });

  test.each([
    ["six fields (seconds)", "0 0 12 * * 0"],
    ["four fields", "12 * * 0"],
    ["a minute out of range", "61 * * * *"],
    ["words", "every sunday"],
    ["doubled spaces", "0  12 * * 0"],
    ["over 200 characters", `${Array.from({ length: 100 }, () => "0").join(",")} 9 * * *`],
  ])("refuses a cron with %s", (_, expression) => {
    expect(refuses(CronExpression, expression)).toBe(true);
    expect(refuses(ScheduleRule, { ...sundays, expression })).toBe(true);
  });

  test("a failed firing's detail is at most 500 characters", () => {
    const failed = (detail: string) =>
      wire(`{"_tag": "Failed", "reason": "start", "detail": "${detail}"}`);

    expect(refuses(ScheduleFiringOutcome, failed("x".repeat(500)))).toBe(false);
    expect(refuses(ScheduleFiringOutcome, failed("x".repeat(501)))).toBe(true);
  });

  test.each(["America/New_York", "Europe/Berlin", "UTC"])("reads the zone %s", (zone) => {
    expect(refuses(ScheduleTimeZone, zone)).toBe(false);
  });

  test.each(["New York", "Mars/Olympus", "+02:00", ""])("refuses the zone %p", (zone) => {
    expect(refuses(ScheduleTimeZone, zone)).toBe(true);
  });

  test.each(["s0", "s01", "S3", "s", "s3 "])("refuses the short id %p", (id) => {
    expect(refuses(ScheduleShortId, id)).toBe(true);
  });
});

describe("Schedule events", () => {
  const firing = `"firingId": "manual:run-7", "scheduleId": "0d2c7f0e", "scheduledFor": "2026-12-13T17:00:00.000Z"`;
  const next = `"nextFiringAt": "2026-12-20T17:00:00.000Z"`;

  const failed = wire(`{
    "_tag": "ScheduleFailed", ${firing}, "manual": false, "reason": "revoked",
    "detail": "The session no longer holds the Grant.", "consecutiveFailures": 3,
    "nextFiringAt": null
  }`);

  const paused = wire(
    `{ "_tag": "SchedulePaused", "scheduleId": "0d2c7f0e", "reason": "failures" }`
  );

  const events = [
    wire(`{ "_tag": "ScheduleCreated", "schedule": ${JSON.stringify(repeating)} }`),
    wire(`{ "_tag": "ScheduleChanged", "schedule": ${JSON.stringify(ownSession)} }`),
    paused,
    wire(`{ "_tag": "ScheduleResumed", "scheduleId": "0d2c7f0e", ${next} }`),
    wire(
      `{ "_tag": "ScheduleCancelled", "scheduleId": "0d2c7f0e", "clearedFiringIds": ["request-a", "request-b"] }`
    ),
    wire(`{
      "_tag": "ScheduleHandedOff", "scheduleId": "0d2c7f0e", ${next},
      "handoff": {
        "firingId": "automatic:sunday", "message": "What was admitted",
        "placement": {"_tag": "NewWorktree", "branch": "sunday-1", "baseRef": "main"},
        "scheduledFor": "2026-12-13T17:00:00.000Z", "manual": false, "missed": 0,
        "sessionId": "s", "turnId": "t", "retried": false
      }
    }`),
    wire(`{
      "_tag": "ScheduleFired", ${firing}, "manual": true, "missed": 0,
      "sessionId": "s", "turnId": null, ${next}
    }`),
    wire(
      `{ "_tag": "ScheduleSkipped", ${firing}, "manual": true, "missed": 3, "reason": "missed", ${next} }`
    ),
    { ...failed, reason: "interrupted" },
  ];

  test.each(events.map((event) => [event["_tag"], event] as const))(
    "%s survives the Host stream unchanged",
    (_, event) => {
      expect(survives(DomainEvent, event)).toEqual(event);
    }
  );

  test("an explicit empty cancellation list stays distinct from an older event", () => {
    const old = wire(`{"_tag":"ScheduleCancelled", "scheduleId":"0d2c7f0e"}`);
    const empty = { ...old, clearedFiringIds: [] };

    expect(survives(DomainEvent, old)).toEqual(old);
    expect(survives(DomainEvent, empty)).toEqual(empty);
  });

  test("old events still decode without inventing a firing id or an admitted message", () => {
    const old = `"scheduleId": "0d2c7f0e", "scheduledFor": "2026-12-13T17:00:00.000Z"`;

    const oldSkip = wire(
      `{"_tag":"ScheduleSkipped", ${old}, "missed":0,"reason":"overlap",${next}}`
    );

    expect(survives(DomainEvent, oldSkip)).toEqual({ ...oldSkip, manual: false });

    const oldEvents = [
      wire(
        `{"_tag":"ScheduleHandedOff", "scheduleId":"0d2c7f0e", ${next}, "handoff":{"scheduledFor":"2026-12-13T17:00:00.000Z", "manual":false, "missed":0, "sessionId":"s", "turnId":"t", "retried":false}}`
      ),
      wire(
        `{"_tag":"ScheduleFired", ${old}, "manual":true, "missed":0, "sessionId":"s", "turnId":"t", ${next}}`
      ),
      wire(
        `{"_tag":"ScheduleFailed", ${old}, "manual":true, "reason":"start", "detail":"not sent", "consecutiveFailures":1, ${next}}`
      ),
    ];

    for (const event of oldEvents) expect(survives(DomainEvent, event)).toEqual(event);
  });

  test.each([
    ["the admitted message", { placement: null }],
    ["the admitted placement", { message: "What was admitted" }],
  ] as const)("a keyed handoff cannot omit %s", (_, part) => {
    const handoff = {
      firingId: "run-now",
      scheduledFor: "2026-12-13T17:00:00.000Z",
      manual: true,
      missed: 0,
      sessionId: "s",
      turnId: "t",
      retried: false,
      ...part,
    };

    expect(refuses(ScheduleHandoff, handoff)).toBe(true);
  });

  test("every Schedule event has a wire case here", () => {
    expect(events.map((event) => event["_tag"])).toEqual([...SCHEDULE_EVENT_TAGS]);
  });

  test.each([
    [
      "a skip without a reason",
      wire(`{ "_tag": "ScheduleSkipped", ${firing}, "missed": 0, ${next} }`),
    ],
    ["a failure reason it doesn't know", { ...failed, reason: "asleep" }],
    ["a pause reason it doesn't know", { ...paused, reason: "bored" }],
    [
      "a handoff without its Turn",
      wire(`{
        "_tag": "ScheduleHandedOff", "scheduleId": "0d2c7f0e", ${next},
        "handoff": { "scheduledFor": "2026-12-13T17:00:00.000Z", "manual": false, "missed": 0,
          "sessionId": "s", "retried": false }
      }`),
    ],
  ])("refuses %s", (_, event) => {
    expect(refuses(DomainEvent, event)).toBe(true);
  });
});

describe("commands", () => {
  const create = {
    scheduleId: "0d2c7f0e",
    workspaceId: "w-webapp",
    message: "Triage the new issues",
    rule: sundays,
    zone: "America/New_York",
    target: newSession,
  };

  test("create leaves grace and end to the Daemon unless given", () => {
    expect(survives(ScheduleCreateInput, create)).toEqual(create);
    const full = { ...create, graceSeconds: null, endsAt: "2027-01-01T00:00:00.000Z" };

    expect(survives(ScheduleCreateInput, full)).toEqual(full);
  });

  test("a change names only what changes, and always which Schedule", () => {
    const change = { scheduleId: "0d2c7f0e", rule: sundays };

    expect(survives(ScheduleChangeInput, change)).toEqual(change);
    expect(refuses(ScheduleChangeInput, { message: "x" })).toBe(true);
  });

  test("a reading is a rule with its words, or unreadable", () => {
    const read = wire(`{
      "_tag": "Read",
      "rule": ${JSON.stringify(sundays)},
      "zone": "America/New_York",
      "reading": "Sundays at 12:00",
      "nextFiringAt": "2026-12-13T17:00:00.000Z"
    }`);

    const unreadable = wire(`{ "_tag": "Unreadable" }`);

    expect(survives(ScheduleTimeReading, read)).toEqual(read);
    expect(survives(ScheduleTimeReading, unreadable)).toEqual(unreadable);
    expect(refuses(ScheduleTimeReading, { ...read, reading: "" })).toBe(true);
  });

  test.each([
    ["a grace period past a year and a day", { graceSeconds: 366 * 24 * 3600 + 1 }],
    ["the grace period that stopped every firing (V-325)", { graceSeconds: 9_000_000_000_000_000 }],
    ["a message longer than the schedule tool takes", { message: "x".repeat(20_001) }],
    ["an id shaped like a short id (V-322)", { scheduleId: "s2" }],
    ["an id with a slash or a space", { scheduleId: "a/b c" }],
    ["an id over 256 characters", { scheduleId: "a".repeat(257) }],
    ["a Worktree path over 4096 characters", { target: farWorktree }],
  ])("create refuses %s", (_, change) => {
    expect(refuses(ScheduleCreateInput, { ...create, ...change })).toBe(true);
  });

  test.each([
    ["a Desktop id", "0f8fad5b-d9cb-469f-a165-70867728950e"],
    ["the schedule tool's id", "sched_mcp:4bd5:call-7"],
    ["an id that only starts like a short id", "s2-nightly"],
  ])("create takes %s", (_, scheduleId) => {
    expect(refuses(ScheduleCreateInput, { ...create, scheduleId })).toBe(false);
  });

  /** A new-session target whose Worktree starts at `baseRef`. */
  const basedOn = (baseRef: string) =>
    wire(`{
      "_tag": "NewSession",
      "start": {
        "harness": "claude",
        "model": null,
        "effort": null,
        "permissionMode": "supervised",
        "placement": { "_tag": "NewWorktree", "baseRef": ${JSON.stringify(baseRef)} }
      }
    }`);

  test.each([
    ["an option", "--lock"],
    ["a short option", "-f"],
    ["a range", "main..evil"],
    ["a reflog selector", "main@{1}"],
    ["a control character", "main\nx"],
    ["a space", "main x"],
    ["a component starting with a dot", "refs/.hidden"],
    ["a .lock ref", "main.lock"],
    ["an empty ref", ""],
  ])("a Worktree base ref git could misread is refused: %s (V-335)", (_, baseRef) => {
    expect(refuses(ScheduleCreateInput, { ...create, target: basedOn(baseRef) })).toBe(true);
    expect(refuses(ScheduleChangeInput, { scheduleId: "s2", target: basedOn(baseRef) })).toBe(true);
  });

  test.each([["main"], ["origin/main"], ["HEAD"], ["v1.2.0"], ["0123abcd"]])(
    "a Worktree base ref %s is taken",
    (baseRef) => {
      expect(refuses(ScheduleCreateInput, { ...create, target: basedOn(baseRef) })).toBe(false);
    }
  );

  test("a change is held to the same grace and message bounds", () => {
    expect(refuses(ScheduleChangeInput, { scheduleId: "s2", graceSeconds: 31_622_400 })).toBe(
      false
    );
    expect(refuses(ScheduleChangeInput, { scheduleId: "s2", graceSeconds: 31_622_401 })).toBe(true);
    expect(refuses(ScheduleChangeInput, { scheduleId: "s2", message: "x".repeat(20_001) })).toBe(
      true
    );
  });

  test("a Schedule already saved with an oversized grace period still loads", () => {
    const poisoned = { ...repeating, graceSeconds: 9_000_000_000_000_000 };

    expect(Schema.decodeUnknownSync(Schedule)(poisoned).graceSeconds).toBe(9_000_000_000_000_000);
  });

  test("the words to read are bounded", () => {
    const payload = ReadScheduleTime.payloadSchema;

    expect(refuses(payload, { words: "every sunday at noon", zone: "UTC" })).toBe(false);
    expect(refuses(payload, { words: "x".repeat(201), zone: "UTC" })).toBe(true);
    expect(refuses(payload, { words: "", zone: "UTC" })).toBe(true);
  });
});

describe("refusals", () => {
  const failure = Schema.toCodecJson(
    Schema.Union([ScheduleTimeInvalid, ScheduleTooOften, ScheduleLimit, ScheduleUnknown])
  );

  test.each([
    [
      new ScheduleTimeInvalid({ field: "cron", message: "The cron has six fields." }),
      "E-SCHEDULE-TIME",
    ],
    [new ScheduleTooOften({ minimumMinutes: 5 }), "E-SCHEDULE-TOO-OFTEN"],
    [new ScheduleLimit({ limit: 10 }), "E-SCHEDULE-LIMIT"],
    [new ScheduleUnknown({ id: "s9" }), "E-SCHEDULE-UNKNOWN"],
  ] as const)("%s carries its code and survives the wire", (error, code) => {
    const back = Schema.decodeUnknownSync(failure)(Schema.encodeSync(failure)(error));

    expect(SCHEDULE_ERROR_CODES[error._tag]).toBe(code);
    expect(back).toEqual(error);
    expect(back.message).toBe(error.message);
  });

  test("the limit and the interval say their numbers", () => {
    expect(new ScheduleLimit({ limit: 10 }).message).toContain("10 active or paused Schedules");
    expect(new ScheduleTooOften({ minimumMinutes: 5 }).message).toContain("every 5 minutes");
  });
});

describe("authority", () => {
  test("schedule is a Grant an Agent Session can be remembered with", () => {
    const remembered = wire(`{
      "_tag": "SessionGrantRemembered", "sessionId": "s", "workspaceId": "w",
      "kind": "schedule", "scope": "workspace"
    }`);

    expect(refuses(SessionGrantKind, "schedule")).toBe(false);
    expect(survives(DomainEvent, remembered)).toEqual(remembered);
  });

  test("a Schedule is a Starter; a Client that never announced schedules reads the user", () => {
    const starter = Starter.cases.Schedule.make({ scheduleId: ScheduleId.make("0d2c7f0e") });

    expect(starterFor(starter, ["schedules"])).toBe(starter);
    expect(starterFor(starter, ["actor.remote-agent"])).toEqual(Starter.cases.User.make({}));
  });

  const tags = [
    "schedules.cancel",
    "schedules.change",
    "schedules.create",
    "schedules.list",
    "schedules.pause",
    "schedules.readTime",
    "schedules.resume",
    "schedules.runNow",
  ] as const;

  test("the group is the eight commands, all served by the Daemon", () => {
    expect([...ScheduleRpcs.requests.keys()].toSorted()).toEqual([...tags]);
    expect(tags.filter((tag) => !DaemonRpcs.requests.has(tag))).toEqual([]);
  });

  test.each([...tags])(
    "%s needs user access, the Desktop App and a Host that fires Schedules",
    (rpc) => {
      expect(decideUserAccess(rpc, null, false)?.what).toBe(rpc);
      expect(decideUserAccess(rpc, null, true)).toBeNull();
      expect(accessFor(rpc, null).access).toBe("client");
      expect(decideDeviceAccess(rpc, null)?.what).toBe(rpc);
      expect(rpcAllowed(rpc, ["settings"])).toBe(false);
      expect(rpcAllowed(rpc, ["schedules"])).toBe(true);
    }
  );
});

describe("Host Settings", () => {
  test("agents hold at most 10 active Schedules unless the user says otherwise", () => {
    const described = describeSetting(SCHEDULE_AGENT_LIMIT_KEY, ScheduleAgentLimit);

    expect(described).toMatchObject({ key: "schedules.agentLimit", default: 10, userOnly: true });
    expect(refuses(ScheduleAgentLimit, -1)).toBe(true);
    expect(refuses(ScheduleAgentLimit, 2.5)).toBe(true);
  });

  test("the time reader is chosen automatically until a Harness is named", () => {
    const described = describeSetting(SCHEDULE_TIME_READER_KEY, ScheduleTimeReaderSetting);
    const choice = { harness: "claude", model: "claude-haiku-5-5", effort: null };

    expect(described).toMatchObject({
      key: "schedules.timeReader",
      default: null,
      userOnly: false,
    });
    expect(survives(ScheduleTimeReaderSetting, choice)).toEqual(choice);
    expect(refuses(ScheduleTimeReaderSetting, { harness: "claude" })).toBe(true);
  });
});

test("a Pairing can't be given the schedule Grant; other Grants still pair", () => {
  const decode = Schema.decodeUnknownOption(PairExtension.payloadSchema);
  expect(Option.isNone(decode({ name: "Raycast", grant: ["read", "schedule"] }))).toBe(true);
  expect(Option.isSome(decode({ name: "Raycast", grant: ["read", "settings", "turn"] }))).toBe(
    true
  );
});
