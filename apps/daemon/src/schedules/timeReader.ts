/** Reads a time from plain words, once, when a Schedule is made or edited (ADR 0145). */
import {
  ScheduleTimeReaderUnavailable,
  type ScheduleTimeReading,
  type ScheduleTimeZone,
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

/** `Unreadable` is an answer, not a failure: the words named no time the model could use. */
export class ScheduleTimeReader extends Context.Service<
  ScheduleTimeReader,
  {
    readonly read: (
      input: ScheduleWords
    ) => Effect.Effect<ScheduleTimeReading, ScheduleTimeReaderUnavailable>;
  }
>()("polaris/daemon/schedules/ScheduleTimeReader") {
  /** The Daemon's layer until N1's reader replaces it. */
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
