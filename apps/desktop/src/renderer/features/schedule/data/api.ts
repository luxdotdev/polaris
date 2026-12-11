/**
 * The user's own Schedule changes over IPC (shared/schedulesContract.ts). A refusal is shown as
 * a Polaris toast with the Daemon's reason, as the session view's commands are.
 */
import type {
  ScheduleChangeInput,
  ScheduleCreateInput,
  ScheduleId,
  ScheduleTimeReading,
} from "@polaris/protocol";
import type { Result } from "../../../../shared/api.ts";
import { newCommandId } from "../../../commands.ts";
import { polaris } from "../../bridge.ts";
import { showRefusal } from "../../session/dispatch.ts";

const toasted = async <A>(title: string, hostKey: string, result: Promise<Result<A>>) => {
  const answer = await result;

  if (!answer.ok) showRefusal(title, answer.error, hostKey);

  return answer.ok;
};

export const createSchedule = (hostKey: string, input: ScheduleCreateInput) =>
  toasted(
    "Couldn't make the schedule",
    hostKey,
    polaris().request("schedules.create", { hostKey, commandId: newCommandId(), ...input })
  );

export const changeSchedule = (hostKey: string, input: ScheduleChangeInput) =>
  toasted(
    "Couldn't save the schedule",
    hostKey,
    polaris().request("schedules.change", { hostKey, commandId: newCommandId(), ...input })
  );

export const pauseSchedule = (hostKey: string, scheduleId: ScheduleId) =>
  toasted(
    "Couldn't pause",
    hostKey,
    polaris().request("schedules.pause", { hostKey, scheduleId, commandId: newCommandId() })
  );

export const resumeSchedule = (hostKey: string, scheduleId: ScheduleId) =>
  toasted(
    "Couldn't resume",
    hostKey,
    polaris().request("schedules.resume", { hostKey, scheduleId, commandId: newCommandId() })
  );

export const deleteSchedule = (hostKey: string, scheduleId: ScheduleId) =>
  toasted(
    "Couldn't delete the schedule",
    hostKey,
    polaris().request("schedules.cancel", { hostKey, scheduleId, commandId: newCommandId() })
  );

export const runScheduleNow = (hostKey: string, scheduleId: ScheduleId) =>
  toasted(
    "Couldn't run it now",
    hostKey,
    polaris().request("schedules.runNow", { hostKey, scheduleId, commandId: newCommandId() })
  );

/** What the Daemon's small model made of the words; a refusal comes back for the popover to show. */
export const readScheduleTime = (
  hostKey: string,
  words: string,
  zone: string
): Promise<Result<ScheduleTimeReading>> =>
  polaris().request("schedules.readTime", { hostKey, words, zone });

/** A new Schedule's id, chosen here so a retried create makes one Schedule. */
export const newScheduleId = (): ScheduleId =>
  // SAFETY: ScheduleId is a branded string the Client chooses for a create (ScheduleCreateInput).
  crypto.randomUUID() as ScheduleId;
