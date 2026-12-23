import { expect, test } from "bun:test";
import {
  type HarnessKind,
  ScheduleRule,
  ScheduleTimeReaderUnavailable,
  type ScheduleTimeReaderChoice,
  ScheduleTimeReading,
  ScheduleTooOften,
  type Timestamp,
} from "@polaris/protocol";
import { Clock, Effect, Latch, Layer, Option, Predicate, type Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Availability } from "../../harness/availability/Availability.ts";
import { HarnessError } from "../../harness/HarnessDriver.ts";
import { report } from "../../suggestedReply/testing.ts";
import { ScheduleTimeReader } from "../timeReader.ts";
import type { TimeBackend } from "./backend.ts";
import { decodeTimeOutput } from "./prompt.ts";
import { scheduleTimeReaderLive } from "./service.ts";

const zone = "America/New_York";

// Thursday Dec 10 2026, 10:00 in New York.
const now: Timestamp = "2026-12-10T15:00:00.000Z";

const CODEX = "codex:gpt-6-luna";

const CLAUDE = "claude:claude-haiku-5-5";

const unreadable = ScheduleTimeReading.cases.Unreadable.make({});

/**
 * A fake Harness: a model listed answers with its raw output, decoded as the live runner
 * decodes it; any other model fails as a signed-out Harness does.
 */
const fakeBackend = (answers: ReadonlyMap<string, Schema.Json>) => {
  const asked: Array<{
    readonly model: string;
    readonly prompt: string;
    readonly daybreak: boolean;
  }> = [];

  const backend: TimeBackend = (harness, job) => {
    const model = `${harness}:${job.model}`;
    const answer = answers.get(model);
    asked.push({ model, prompt: job.prompt, daybreak: job.daybreak === true });

    return answer === undefined
      ? Effect.fail(new HarnessError({ harness, message: "signed out" }))
      : Effect.succeed(decodeTimeOutput(answer));
  };

  return { backend, asked };
};

const reader = (options: {
  readonly backend: TimeBackend;
  readonly ready?: ReadonlyArray<HarnessKind>;
  readonly choice?: ScheduleTimeReaderChoice | null;
}) =>
  scheduleTimeReaderLive({
    backend: options.backend,
    choice: Effect.succeed(options.choice ?? null),
  }).pipe(
    Layer.provide(
      Layer.succeed(Availability)(
        Availability.of({
          get: () => Effect.succeed(report(...(options.ready ?? ["claude", "codex"]))),
          changes: Stream.empty,
        })
      )
    )
  );

type Options = Parameters<typeof reader>[0];

const readEffect = (words: string, options: Options) =>
  Effect.flatMap(ScheduleTimeReader, (r) => r.read({ words, zone, now })).pipe(
    Effect.provide(reader(options))
  );

const read = (words: string, options: Options) => Effect.runPromise(readEffect(words, options));

/** A reading that must be `Read`; `Unreadable` fails the test. */
const readOk = (words: string, options: Options) =>
  Effect.runPromise(
    Effect.flatMap(readEffect(words, options), (reading) =>
      Predicate.isTagged(reading, "Read") ? Effect.succeed(reading) : Effect.die("unreadable")
    )
  );

const refusal = (words: string, options: Options) =>
  Effect.runPromise(Effect.flip(readEffect(words, options)));

test("readable: the model's local time becomes the instant in the zone, read back by code", async () => {
  const { backend, asked } = fakeBackend(
    new Map([[CODEX, JSON.stringify({ kind: "once", at: "2026-12-14T09:00", cron: null })]])
  );

  expect(await read("next monday morning", { backend })).toEqual(
    ScheduleTimeReading.cases.Read.make({
      rule: ScheduleRule.cases.Once.make({ at: "2026-12-14T14:00:00.000Z" }),
      zone,
      reading: "Dec 14 at 09:00 · New York time",
      nextFiringAt: "2026-12-14T14:00:00.000Z",
    })
  );
  expect(asked[0]!.prompt).toContain("Now there: Thursday 2026-12-10T10:00");
});

test("readable: a repeat from Claude Code's structured output", async () => {
  const { backend } = fakeBackend(
    new Map([[CLAUDE, { kind: "repeat", cron: "0 12 * * 0", at: null }]])
  );

  expect(await read("every sunday around lunch", { backend, ready: ["claude"] })).toEqual(
    ScheduleTimeReading.cases.Read.make({
      rule: ScheduleRule.cases.Cron.make({ expression: "0 12 * * 0" }),
      zone,
      reading: "Sundays at 12:00 · next Dec 13 · New York time",
      nextFiringAt: "2026-12-13T17:00:00.000Z",
    })
  );
});

test("unreadable: the model says none", async () => {
  const { backend } = fakeBackend(new Map([[CODEX, '{"kind":"none","at":null,"cron":null}']]));

  expect(await read("when the moon is full", { backend })).toEqual(unreadable);
});

test.each<[string, Schema.Json]>([
  ["prose", "Sure! Every Sunday at noon."],
  ["a six-field cron", { kind: "repeat", cron: "0 0 12 * * 0", at: null }],
  ["a cron Effect rejects", { kind: "repeat", cron: "0 25 * * *", at: null }],
  ["a time with an offset", { kind: "once", at: "2026-12-14T09:00-05:00", cron: null }],
  ["a date that doesn't exist", { kind: "once", at: "2026-02-30T09:00", cron: null }],
  ["a missing field", { kind: "once", at: "2026-12-14T09:00" }],
  ["an unknown kind", { kind: "sometimes", at: null, cron: null }],
  ["text after the cron", { kind: "repeat", cron: "0 12 * * 0 # rm -rf", at: null }],
])("malformed output (%s) is unreadable, and no other model is asked", async (_, answer) => {
  const { backend, asked } = fakeBackend(
    new Map<string, Schema.Json>([
      [CODEX, answer],
      [CLAUDE, { kind: "repeat", cron: "0 12 * * 0", at: null }],
    ])
  );

  expect(await read("sunday-ish", { backend })).toEqual(unreadable);
  expect(asked).toHaveLength(1);
});

test("a rule under 5 minutes is refused as too often", async () => {
  const { backend } = fakeBackend(
    new Map([[CODEX, { kind: "repeat", cron: "*/2 * * * *", at: null }]])
  );

  expect(await refusal("constantly", { backend })).toEqual(
    new ScheduleTooOften({ minimumMinutes: 5 })
  );
});

test("a past one-off is unreadable", async () => {
  const { backend } = fakeBackend(
    new Map([[CODEX, { kind: "once", at: "2026-12-10T09:59", cron: null }]])
  );

  expect(await read("a minute ago", { backend })).toEqual(unreadable);
});

test("a repeat under 5 elapsed minutes across New York's spring-forward is refused as too often", async () => {
  const { backend } = fakeBackend(
    new Map([[CODEX, { kind: "repeat", cron: "0,59 1,3 * * *", at: null }]])
  );

  // 01:59 EST then 03:00 EDT on Mar 14 2027: one elapsed minute apart.
  expect(await refusal("at 1:00, 1:59, 3:00 and 3:59", { backend })).toEqual(
    new ScheduleTooOften({ minimumMinutes: 5 })
  );
});

test.each([
  ["a local time the spring-forward skips", "2027-03-14T02:30"],
  ["a local time the fall-back repeats", "2027-11-07T01:30"],
])("%s is unreadable, never shifted to another time", async (_, at) => {
  const { backend } = fakeBackend(new Map([[CODEX, { kind: "once", at, cron: null }]]));

  expect(await read("that odd time", { backend })).toEqual(unreadable);
});

test("fallback order: the Setting's choice, then Suggested Reply's picks, skipping failures", async () => {
  const { backend, asked } = fakeBackend(
    new Map([[CLAUDE, { kind: "once", at: "2026-12-11T08:00", cron: null }]])
  );

  const result = await readOk("first thing tomorrow", {
    backend,
    choice: { harness: "claude", model: "claude-sonnet-5-5", effort: "low" },
  });

  expect(asked.map((a) => a.model)).toEqual(["claude:claude-sonnet-5-5", CODEX, CLAUDE]);
  expect(result.rule).toEqual(ScheduleRule.cases.Once.make({ at: "2026-12-11T13:00:00.000Z" }));
});

test("a choice saved with a retired Daybreak id is asked as gpt-6-sol with Daybreak", async () => {
  const { backend, asked } = fakeBackend(
    new Map([["codex:gpt-6-sol", '{"kind":"none","at":null,"cron":null}']])
  );

  const choice = { harness: "codex", model: "daybreak-blue", effort: null } as const;
  expect(await read("when it rains", { backend, choice })).toEqual(unreadable);
  expect(asked).toMatchObject([{ model: "codex:gpt-6-sol", daybreak: true }]);
});

test("fallback order: a Harness that isn't ready is never asked", async () => {
  const { backend, asked } = fakeBackend(
    new Map([[CLAUDE, { kind: "none", at: null, cron: null }]])
  );

  await read("whenever", { backend, ready: ["claude"] });

  expect(asked.map((a) => a.model)).toEqual([CLAUDE]);
});

test("every reader failing, or none ready, is unavailable", async () => {
  const failing = fakeBackend(new Map());
  const none = fakeBackend(new Map());

  expect(await refusal("whenever", { backend: failing.backend })).toBeInstanceOf(
    ScheduleTimeReaderUnavailable
  );
  expect(failing.asked).toHaveLength(2);
  expect(await refusal("whenever", { backend: none.backend, ready: [] })).toBeInstanceOf(
    ScheduleTimeReaderUnavailable
  );
  expect(none.asked).toHaveLength(0);
});

test("deterministic forms ask no model, even with none ready", async () => {
  const { backend, asked } = fakeBackend(new Map());
  const presets = ["In 1 hour", "Tomorrow 9:00", "Weekdays 9:00", "Weekly", "every weekday at 8"];

  for (const words of presets)
    expect((await readOk(words, { backend, ready: [] })).reading).toContain("New York time");

  expect(await refusal("every 2 minutes", { backend, ready: [] })).toBeInstanceOf(ScheduleTooOften);
  expect(asked).toHaveLength(0);
});

// V-319: every call that needed the model started a model job, with no bound on how many ran.
test("a third read while two models are still reading is refused as busy, without asking a model", async () => {
  const asked: Array<string> = [];
  const occupied = Latch.makeUnsafe(false);

  const backend: TimeBackend = (harness) =>
    Effect.suspend(() => {
      asked.push(harness);

      if (asked.length === 1) return Effect.never;

      if (asked.length === 2) return occupied.open.pipe(Effect.andThen(Effect.never));

      return Effect.succeed(Option.none());
    });

  const refused = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const clock = yield* TestClock.make();
        const r = yield* ScheduleTimeReader;

        const reading = r
          .read({ words: "when the moon is full", zone, now })
          .pipe(Effect.provideService(Clock.Clock, clock));

        yield* Effect.forkScoped(reading);
        yield* Effect.forkScoped(reading);
        yield* occupied.await;

        return yield* Effect.flip(reading);
      })
    ).pipe(Effect.provide(reader({ backend })))
  );

  expect(refused).toEqual(
    new ScheduleTimeReaderUnavailable({
      message: "The time reader is busy with other words. Try again in a moment, or pick a preset.",
    })
  );
  expect(asked).toHaveLength(2);
});
