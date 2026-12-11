/**
 * Schedules over IPC (ENG-1512, ADR 0145): each request forwards the `schedules.*` RPC of the
 * same name (capability `schedules`). The renderer reads Schedules from the Host feed; `list` only
 * seeds them until the Host's Snapshot carries them.
 */
import {
  CancelSchedule,
  ChangeSchedule,
  CreateSchedule,
  ListSchedules,
  PauseSchedule,
  ReadScheduleTime,
  ResumeSchedule,
  RunScheduleNow,
  type Schedule,
  ScheduleAgentLimit,
  ScheduleTimeReaderSetting,
  type ScheduleList,
  type ScheduleTimeReading,
} from "@polaris/protocol";
import { Schema } from "effect";

const OnHost = { hostKey: Schema.String.check(Schema.isMinLength(1)) };

const onHost = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ ...OnHost, ...fields });

/** A Schedule alert's copy, published with the Needs You summary for its native banner. */
export const ScheduleAlertInput = Schema.Struct({
  ...OnHost,
  workspaceId: Schema.String,
  scheduleId: Schema.String,
  id: Schema.String,
  title: Schema.String,
  subtitle: Schema.String,
  body: Schema.String,
});

export const SchedulesRequestInputs = {
  "schedules.create": onHost(CreateSchedule.payloadSchema.fields),
  "schedules.change": onHost(ChangeSchedule.payloadSchema.fields),
  "schedules.pause": onHost(PauseSchedule.payloadSchema.fields),
  "schedules.resume": onHost(ResumeSchedule.payloadSchema.fields),
  "schedules.cancel": onHost(CancelSchedule.payloadSchema.fields),
  "schedules.runNow": onHost(RunScheduleNow.payloadSchema.fields),
  "schedules.readTime": onHost(ReadScheduleTime.payloadSchema.fields),
  "schedules.list": onHost(ListSchedules.payloadSchema.fields),
  /** The Host Settings `schedules.agentLimit` and `schedules.timeReader`, read together. */
  "schedules.hostSettings": onHost({}),
  "schedules.setAgentLimit": onHost({ limit: ScheduleAgentLimit }),
  "schedules.setTimeReader": onHost({ choice: ScheduleTimeReaderSetting }),
} as const;

/** A Host's Schedule settings as Settings shows them. */
export interface ScheduleHostSettings {
  readonly agentLimit: typeof ScheduleAgentLimit.Type;
  readonly timeReader: typeof ScheduleTimeReaderSetting.Type;
}

export interface SchedulesRequestOutputs {
  readonly "schedules.create": Schedule;
  readonly "schedules.change": Schedule;
  readonly "schedules.pause": Schedule;
  readonly "schedules.resume": Schedule;
  readonly "schedules.cancel": null;
  readonly "schedules.runNow": Schedule;
  readonly "schedules.readTime": ScheduleTimeReading;
  readonly "schedules.list": ScheduleList;
  readonly "schedules.hostSettings": ScheduleHostSettings;
  readonly "schedules.setAgentLimit": null;
  readonly "schedules.setTimeReader": null;
}
