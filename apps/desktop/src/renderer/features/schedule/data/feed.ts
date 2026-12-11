/**
 * A Host's Schedules in the renderer (ENG-1512): read from its Host model, where the Host feed
 * folds them (store/hostSchedules.ts), so resume and ordering follow the one feed.
 */
import type { WorkspaceId } from "@polaris/protocol";
import { Predicate } from "effect";
import { useMemo } from "react";
import { useApp } from "../../../shell/hooks.ts";
import { type ScheduleData, scheduleOrder } from "../../../store/hostSchedules.ts";
import type { SessionData } from "../../../store/plain.ts";

export const SCHEDULES = "schedules";

const NONE: ReadonlyArray<ScheduleData> = [];

/** The Host's Schedules, soonest first; empty until its feed has them. */
export const useSchedules = (hostKey: string | null): ReadonlyArray<ScheduleData> => {
  const schedules = useApp((s) =>
    hostKey === null ? undefined : s.hostModels[hostKey]?.schedules
  );

  return useMemo(() => (schedules === undefined ? NONE : scheduleOrder(schedules)), [schedules]);
};

/** One Workspace's Schedules, in the Host's order (soonest first, paused and done last). */
export const workspaceSchedules = (
  schedules: ReadonlyArray<ScheduleData>,
  workspaceId: WorkspaceId
): ReadonlyArray<ScheduleData> => schedules.filter((s) => s.workspaceId === workspaceId);

/** The Schedule that started a session, if its Starter is one and it's still listed. */
export const startedBySchedule = (
  schedules: ReadonlyArray<ScheduleData>,
  starter: SessionData["starter"]
): ScheduleData | null => {
  if (!Predicate.isTagged(starter, "Schedule")) return null;

  return schedules.find((s) => s.id === starter.scheduleId) ?? null;
};
