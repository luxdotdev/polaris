import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { Command } from "./commands.ts";
import { HarnessSelection, SweepPair, TaskSweep } from "./constellation/domain.ts";
import {
  DAYBREAK_DEFAULT_MODEL,
  DaybreakRedRefused,
  daybreakAccessOf,
  isLegacyDaybreakId,
  normalizeDaybreak,
} from "./daybreak.ts";
import { DomainEvent } from "./events.ts";
import type { DaybreakAccess, ModelDaybreak } from "./models.ts";
import { ReviewerChoice, ReviewerRun, Walkthrough, WalkthroughSettings } from "./review.ts";
import { HarnessModels } from "./rpc.ts";
import { ScheduleStartOptions } from "./schedules.ts";
import { SuggestedReplyFallback } from "./suggestedReply.ts";
import { SweepPairing } from "./vulnerabilities.ts";

const picked = (model: string | null, daybreak?: boolean | null) =>
  Result.getOrThrow(normalizeDaybreak({ model, daybreak }));

describe("normalizeDaybreak", () => {
  test.each([
    ["gpt-daybreak-blue-latest", "gpt-6-sol"],
    ["daybreak-blue", "gpt-6-sol"],
    ["daybreak-blue-latest", "gpt-6-sol"],
    [" Daybreak-Blue ", "gpt-6-sol"],
    ["openai/gpt-daybreak-blue-latest", "openai/gpt-6-sol"],
  ])("the retired id %s becomes %s with Daybreak on", (legacy, model) => {
    expect(picked(legacy)).toEqual({ model, daybreak: true });
  });

  test("a retired Blue id turns Daybreak on even when the pick said off", () => {
    expect(picked("daybreak-blue", false)).toEqual({ model: "gpt-6-sol", daybreak: true });
  });

  test.each([
    "gpt-daybreak-red-latest",
    "daybreak-red",
    "daybreak-red-latest",
    "openai/Daybreak-Red",
  ])("Daybreak Red (%s) is refused, with or without Daybreak asked for", (model) => {
    for (const daybreak of [undefined, true, false]) {
      const result = normalizeDaybreak({ model, daybreak });

      expect(Result.isFailure(result) && result.failure).toBeInstanceOf(DaybreakRedRefused);
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        model,
        message: "Polaris doesn't run Daybreak Red. Choose gpt-6-sol with Daybreak on instead.",
      });
    }
  });

  test.each<[string | null, boolean | null | undefined, boolean]>([
    ["gpt-6-sol", true, true],
    ["gpt-6-sol", false, false],
    ["gpt-6-sol", undefined, false],
    ["gpt-6.3-astra", null, false],
    ["claude-mythos-5-2", undefined, false],
    ["openai/gpt-6-luna", true, true],
    [null, true, true],
    [null, undefined, false],
  ])("a current pick passes as it is: %s, daybreak %s", (model, daybreak, on) => {
    expect(picked(model, daybreak)).toEqual({ model, daybreak: on });
  });

  test("only retired Daybreak ids are legacy", () => {
    expect(
      ["daybreak-blue", "openai/gpt-daybreak-red-latest", DAYBREAK_DEFAULT_MODEL, "daybreak"].map(
        isLegacyDaybreakId
      )
    ).toEqual([true, true, false, false]);
  });
});

describe("daybreakAccessOf", () => {
  test.each<[string, ReadonlyArray<ModelDaybreak | null | undefined>, DaybreakAccess]>([
    ["one Model takes it", ["unavailable", "available", null], "granted"],
    ["the account isn't enrolled", ["enrollmentRequired", "unavailable"], "notGranted"],
    ["no Model takes it", ["unavailable"], "notGranted"],
    ["no Model reports Daybreak", [null, undefined], "unknown"],
    ["an empty list", [], "unknown"],
  ])("%s", (_, rows, access) => {
    expect(
      daybreakAccessOf(rows.map((daybreak) => (daybreak === undefined ? {} : { daybreak })))
    ).toBe(access);
  });
});

const START =
  '{"_tag":"StartSession","sessionId":"s","workspaceId":"w","harness":"codex",' +
  '"placement":{"_tag":"InPlace"},"permissionMode":"supervised","model":"gpt-6-sol",' +
  '"effort":null,"prompt":"hi","attachments":[]}';

const PAIRING =
  '{"constellationId":"c","taskId":"SR","worker":"SR-1","harness":"codex",' +
  '"model":"gpt-6-sol","pairs":2,"partitioned":false}';

const PICK = '{"harness":"codex","model":"gpt-6-sol","effort":null}';

const WALKTHROUGH =
  '{"state":"ready","markdown":"","head":"h","fromHead":null,"fullSummaryId":null,' +
  '"harness":"codex","model":"gpt-6-sol","effort":null,"sessionId":null,"lines":1,' +
  '"tokensEstimate":null,"filesRead":0,"filesTotal":1,"startedAt":null,"durationMs":null,' +
  '"tokens":null,"reason":null,"evidence":null}';

/** Each schema a Daybreak choice travels in, as JSON text from before the field existed. */
const carriers: ReadonlyArray<[string, Schema.Codec<unknown, unknown>, string]> = [
  ["StartSession", Command, START],
  ["SetModel", Command, '{"_tag":"SetModel","sessionId":"s","model":"gpt-6-sol","effort":null}'],
  [
    "ForkSession",
    Command,
    '{"_tag":"ForkSession","sessionId":"s","fromSessionId":"p","fromTurnId":"t","harness":"codex"}',
  ],
  [
    "SessionModelChanged",
    DomainEvent,
    '{"_tag":"SessionModelChanged","sessionId":"s","model":"gpt-6-sol","effort":null}',
  ],
  ["HarnessSelection", HarnessSelection, '{"harness":"codex","model":"gpt-6-sol"}'],
  ["SweepPair", SweepPair, '{"harness":"codex","model":"gpt-6-sol"}'],
  [
    "TaskSweep Pair",
    TaskSweep,
    '{"_tag":"Pair","of":"SR","scope":"relay","harness":"codex","model":"gpt-6-sol","effort":null}',
  ],
  ["SweepPairing", SweepPairing, PAIRING],
  [
    "Schedule start options",
    ScheduleStartOptions,
    '{"harness":"codex","model":"gpt-6-sol","effort":null,"permissionMode":"supervised",' +
      '"placement":{"_tag":"InPlace"}}',
  ],
  ["ReviewerChoice", ReviewerChoice, PICK],
  ["ReviewerRun", ReviewerRun, '{"harness":"codex","model":null,"effort":null,"sessionId":null}'],
  ["WalkthroughSettings", WalkthroughSettings, PICK],
  ["Walkthrough", Walkthrough, WALKTHROUGH],
  ["SuggestedReplyFallback", SuggestedReplyFallback, PICK],
];

const Relayed = Schema.fromJsonString(
  Schema.Struct({ daybreak: Schema.optionalKey(Schema.Boolean) })
);

/** Decodes wire text and encodes it again, as a peer on this build relays it. */
const relay = (schema: Schema.Codec<unknown, unknown>, text: string) => {
  const codec = Schema.fromJsonString(Schema.toCodecJson(schema));

  return Schema.decodeUnknownSync(Relayed)(
    Schema.encodeSync(codec)(Schema.decodeUnknownSync(codec)(text))
  );
};

describe("Daybreak on the wire", () => {
  test.each(carriers)("%s keeps a Daybreak choice through JSON", (_, schema, before) => {
    const chosen = `${before.slice(0, -1)},"daybreak":true}`;

    expect(relay(schema, chosen)).toEqual({ daybreak: true });
  });

  test.each(carriers)("%s from before Daybreak decodes and adds no key", (_, schema, before) => {
    expect(relay(schema, before)).toEqual({});
  });

  test("a model list from a Daemon that gated the alias keeps its gate and reports no Daybreak", () => {
    const older = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.toCodecJson(HarnessModels))
    )(
      '{"harness":"codex","switchesModel":true,"fetchedAt":"2026-12-01T00:00:00Z",' +
        '"access":{"daybreak":"granted","cvp":"unknown"},"models":[{"id":"gpt-daybreak-blue-latest",' +
        '"name":"Daybreak Blue","description":null,"efforts":[],"defaultEffort":null,' +
        '"isDefault":false,"security":true,"gate":"daybreak"}]}'
    );

    expect(older.models[0]).toMatchObject({ gate: "daybreak" });
    expect(older.models[0]?.daybreak ?? null).toBeNull();
    expect(older.access.daybreak).toBe("granted");
    expect(daybreakAccessOf(older.models)).toBe("unknown");
  });
});
