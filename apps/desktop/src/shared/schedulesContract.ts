/**
 * Schedules over IPC (ENG-1512, ADR 0145): every Schedule on a Host as `@polaris/client`'s
 * `watchSchedules` keeps it, and the user's own changes, each forwarding the `schedules.*` RPC
 * of the same name (capability `schedules`).
 */
import {
  CancelSchedule,
  ChangeSchedule,
  CreateSchedule,
  PauseSchedule,
  ReadScheduleTime,
  ResumeSchedule,
  RunScheduleNow,
  type Schedule,
  type ScheduleTimeReading,
} from "@polaris/protocol";
import { Schema } from "effect";

const OnHost = { hostKey: Schema.String.check(Schema.isMinLength(1)) };

const onHost = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ ...OnHost, ...fields });

export const SchedulesRequestInputs = {
  "schedules.create": onHost(CreateSchedule.payloadSchema.fields),
  "schedules.change": onHost(ChangeSchedule.payloadSchema.fields),
  "schedules.pause": onHost(PauseSchedule.payloadSchema.fields),
  "schedules.resume": onHost(ResumeSchedule.payloadSchema.fields),
  "schedules.cancel": onHost(CancelSchedule.payloadSchema.fields),
  "schedules.runNow": onHost(RunScheduleNow.payloadSchema.fields),
  "schedules.readTime": onHost(ReadScheduleTime.payloadSchema.fields),
} as const;

export interface SchedulesRequestOutputs {
  readonly "schedules.create": Schedule;
  readonly "schedules.change": Schedule;
  readonly "schedules.pause": Schedule;
  readonly "schedules.resume": Schedule;
  readonly "schedules.cancel": null;
  readonly "schedules.runNow": Schedule;
  readonly "schedules.readTime": ScheduleTimeReading;
}

export const SchedulesSubscriptionInputs = {
  /** Every Schedule on the Host the user may see, then the whole list on each change. */
  "schedules.watch": Schema.Struct(OnHost),
} as const;

export interface SchedulesSubscriptionItems {
  readonly "schedules.watch": ReadonlyArray<Schedule>;
}
