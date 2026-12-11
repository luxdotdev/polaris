/** Reads a time from plain words, once, when a Schedule is made or edited (ADR 0145). */
import {
  ScheduleTimeReaderUnavailable,
  type ScheduleTimeReading,
  type ScheduleTimeZone,
  type ScheduleTooOften,
  type Timestamp,
} from "@polaris/protocol";
import { Context, Effect, Layer } from "effect";

export interface ScheduleWords {
  readonly words: string;
  /** The zone the words are meant in, and the one the rule is read in. */
  readonly zone: ScheduleTimeZone;
  /** "Tomorrow" and "in an hour" count from here. */
  readonly now: Timestamp;
}

/**
 * `Unreadable` is an answer, not a failure: the words named no time the model could use.
 * `ScheduleTooOften`: they named a repeat under the 5-minute floor.
 */
export class ScheduleTimeReader extends Context.Service<
  ScheduleTimeReader,
  {
    readonly read: (
      input: ScheduleWords
    ) => Effect.Effect<ScheduleTimeReading, ScheduleTimeReaderUnavailable | ScheduleTooOften>;
  }
>()("polaris/daemon/schedules/ScheduleTimeReader") {
  /** The Daemon's layer until the live one (`timeReader/`) is mounted. */
  static readonly layerUnavailable = Layer.succeed(
    ScheduleTimeReader,
    ScheduleTimeReader.of({
      read: () =>
        Effect.fail(
          new ScheduleTimeReaderUnavailable({
            message: "This Host can't read a time from words yet. Pick a preset instead.",
          })
        ),
    })
  );
}
