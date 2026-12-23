/**
 * The live `ScheduleTimeReader` (ADR 0145): common words read in code, the rest by one small
 * structured request, modelled on the Suggested Reply fallback (`suggestedReply/service.ts`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SCHEDULE_MIN_INTERVAL_MINUTES,
  SCHEDULE_TIME_READER_KEY,
  type ScheduleRule,
  ScheduleTimeReaderChoice,
  ScheduleTimeReaderUnavailable,
  ScheduleTimeReading,
  type ScheduleTimeZone,
  ScheduleTooOften,
  type Timestamp,
} from "@polaris/protocol";
import { Duration, Effect, Layer, Option, Schema, Semaphore } from "effect";
import { Availability } from "../../harness/availability/Availability.ts";
import { HarnessError } from "../../harness/HarnessDriver.ts";
import { hostSettings } from "../../settings/index.ts";
import type { RunnableFallback } from "../../suggestedReply/rules.ts";
import { UsageIndex } from "../../usage/service.ts";
import { ScheduleTimeReader, type ScheduleWords } from "../timeReader.ts";
import type { TimeBackend } from "./backend.ts";
import { readerCandidates } from "./candidates.ts";
import {
  instructions,
  ruleFromAnswer,
  type TimeAnswer,
  timeJsonSchema,
  timePrompt,
} from "./prompt.ts";
import { readingOf } from "./reading.ts";
import { checkRule } from "./rule.ts";
import { readWords } from "./words.ts";

/** The user is waiting on the When popover; a slower model is dropped. */
export const READ_TIMEOUT = Duration.seconds(15);

/** Model reads at once on a Host; one more is refused, so no caller can pile up model jobs. */
export const MODEL_READS = 2;

export interface TimeReaderOptions {
  /** Default: the inline runners, loaded on the first words that need a model. */
  readonly backend?: TimeBackend;
  readonly timeout?: Duration.Input;
  /** Default: the Host Setting `schedules.timeReader`, read at each request. */
  readonly choice?: Effect.Effect<ScheduleTimeReaderChoice | null>;
}

const busy = () =>
  new ScheduleTimeReaderUnavailable({
    message: "The time reader is busy with other words. Try again in a moment, or pick a preset.",
  });

const unavailable = () =>
  new ScheduleTimeReaderUnavailable({
    message: "No Harness is ready to read a time from words. Pick a preset instead.",
  });

const unreadable = ScheduleTimeReading.cases.Unreadable.make({});

const decodeChoice = Schema.decodeUnknownOption(Schema.NullOr(ScheduleTimeReaderChoice));

/** The saved choice; an unreadable store or value falls back to the automatic picks. */
const settingChoice = Effect.sync(() => {
  try {
    return Option.getOrNull(decodeChoice(hostSettings().get(SCHEDULE_TIME_READER_KEY).value));
  } catch {
    return null;
  }
});

const defaultBackend = () => Effect.promise(async () => (await import("./live.ts")).liveTime);

/** A fresh directory only this user can write, removed when the request's scope closes. */
const scratch = Effect.acquireRelease(
  Effect.tryPromise({
    try: () => mkdtemp(join(tmpdir(), "polaris-time-")),
    catch: (cause) =>
      new HarnessError({
        harness: "polaris",
        message: "Could not make a scratch directory",
        cause,
      }),
  }),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true }))
);

const ask = (backend: TimeBackend, choice: RunnableFallback, prompt: string) =>
  Effect.scoped(
    Effect.flatMap(scratch, (dir) =>
      backend(
        choice.harness,
        {
          instructions,
          prompt,
          schema: timeJsonSchema,
          model: choice.model,
          effort: choice.effort,
          daybreak: choice.daybreak,
          read: false,
        },
        dir
      )
    )
  );

/** The first reader that answers at all: one signed out or failing hands over to the next. */
const firstAnswer = (
  backend: TimeBackend,
  candidates: ReadonlyArray<RunnableFallback>,
  prompt: string
): Effect.Effect<Option.Option<TimeAnswer>, HarnessError> => {
  const [choice, ...rest] = candidates;

  if (choice === undefined)
    return Effect.fail(new HarnessError({ harness: "polaris", message: "no reader answered" }));

  return ask(backend, choice, prompt).pipe(
    Effect.catch((error) =>
      rest.length === 0
        ? Effect.fail(error)
        : Effect.logInfo(`time reader: ${choice.harness} failed, trying the next`).pipe(
            Effect.andThen(firstAnswer(backend, rest, prompt))
          )
    )
  );
};

/** The rule checked against now and the floor, with the reading code writes for it. */
export const readRule = (
  rule: ScheduleRule,
  zone: ScheduleTimeZone,
  now: Timestamp
): Effect.Effect<ScheduleTimeReading, ScheduleTooOften> => {
  const checked = checkRule(rule, zone, now);

  if (checked === "too-often")
    return Effect.fail(new ScheduleTooOften({ minimumMinutes: SCHEDULE_MIN_INTERVAL_MINUTES }));

  if (checked === "past") return Effect.succeed(unreadable);

  return Effect.succeed(
    ScheduleTimeReading.cases.Read.make({
      rule,
      zone,
      reading: readingOf(rule, zone, checked.next, now),
      nextFiringAt: checked.next,
    })
  );
};

const make = (options: TimeReaderOptions) =>
  Effect.gen(function* () {
    const availability = yield* Availability;
    const usage = yield* Effect.serviceOption(UsageIndex);
    const choice = options.choice ?? settingChoice;
    const timeout = options.timeout ?? READ_TIMEOUT;
    const reads = yield* Semaphore.make(MODEL_READS);
    let backend = options.backend;

    const read = Effect.fn("schedules.timeReader.read")(function* ({
      words,
      zone,
      now,
    }: ScheduleWords) {
      const known = readWords(words, zone, now);

      if (Option.isSome(known)) {
        yield* Effect.annotateCurrentSpan("schedules.timeReader.source", "words");

        return yield* readRule(known.value, zone, now);
      }

      const limits = Option.isSome(usage) ? yield* usage.value.planLimits : [];

      const candidates = readerCandidates(
        yield* choice,
        yield* availability.get("when-stale"),
        limits
      );

      if (candidates.length === 0) return yield* unavailable();

      backend ??= yield* defaultBackend();

      const asked = yield* firstAnswer(backend, candidates, timePrompt(words, zone, now)).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () => Effect.fail(new HarnessError({ harness: "polaris", message: "timed out" })),
        }),
        Effect.tapError((error) => Effect.logWarning("time reader failed", error)),
        Effect.mapError(unavailable),
        reads.withPermitsIfAvailable(1)
      );

      if (Option.isNone(asked)) return yield* busy();
      const answer = asked.value;

      yield* Effect.annotateCurrentSpan("schedules.timeReader.source", "model");

      // Malformed output is the model failing to read the words, not a missing reader.
      return yield* Option.match(
        Option.flatMap(answer, (a) => ruleFromAnswer(a, zone)),
        {
          onNone: () => Effect.succeed(unreadable),
          onSome: (rule) => readRule(rule, zone, now),
        }
      );
    });

    return ScheduleTimeReader.of({ read });
  });

/** The Daemon's reader, on the Host's Availability (and Usage, when it has one). */
export const scheduleTimeReaderLive = (options: TimeReaderOptions = {}) =>
  Layer.effect(ScheduleTimeReader, make(options));
