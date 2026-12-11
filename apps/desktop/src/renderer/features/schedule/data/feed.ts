/**
 * Every Host's Schedules in the renderer (ENG-1512), from main's `schedules.watch`. One watch per
 * Host is shared by everything reading it (the page, sidebar rows, Mission Control) and closes
 * when the last reader goes; a new connection epoch opens it again.
 */
import type { Schedule, WorkspaceId } from "@polaris/protocol";
import { Predicate } from "effect";
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { polaris } from "../../bridge.ts";
import { hasCapability } from "../../session/hooks.ts";
import { useApp } from "../../../shell/hooks.ts";
import type { SessionData } from "../../../store/plain.ts";

export const SCHEDULES = "schedules";

interface SchedulesState {
  readonly byHost: Readonly<Record<string, ReadonlyArray<Schedule>>>;
}

export const schedulesStore = createStore<SchedulesState>(() => ({ byHost: {} }));

const NONE: ReadonlyArray<Schedule> = [];

interface Watch {
  readers: number;
  readonly close: () => void;
}

const watches = new Map<string, Watch>();

/** Opens (or joins) the Host's watch; the returned function leaves it. */
const retain = (hostKey: string, epoch: number) => {
  const key = `${hostKey}\u0000${epoch}`;
  const open = watches.get(key);

  if (open !== undefined) open.readers += 1;
  else
    watches.set(key, {
      readers: 1,
      close: polaris().subscribe(
        "schedules.watch",
        { hostKey },
        {
          items: (lists) => {
            const latest = lists.at(-1);

            if (latest === undefined) return;
            schedulesStore.setState((s) => ({ byHost: { ...s.byHost, [hostKey]: latest } }));
          },
          end: () => undefined,
        }
      ),
    });

  return () => {
    const watch = watches.get(key);

    if (watch === undefined) return;
    watch.readers -= 1;

    if (watch.readers > 0) return;
    watch.close();
    watches.delete(key);
  };
};

/** Keeps the watch of each Host in `hostKeys` open while mounted, where its Daemon has Schedules. */
export const useScheduleWatch = (hostKeys: ReadonlyArray<string>) => {
  const live = useApp((s) =>
    s.hosts
      .filter((h) => hostKeys.includes(h.key) && h.status.state === "connected")
      .filter((h) => hasCapability(h, SCHEDULES))
      .map((h) => `${h.key}\u0000${h.status.epoch ?? 0}`)
      .join("\u0001")
  );

  useEffect(() => {
    if (live === "") return;

    const releases = live.split("\u0001").map((entry) => {
      const [hostKey = "", epoch = "0"] = entry.split("\u0000");

      return retain(hostKey, Number(epoch));
    });

    return () => {
      for (const release of releases) release();
    };
  }, [live]);
};

/** The Host's Schedules, kept live while mounted; empty until they arrive. */
export const useSchedules = (hostKey: string | null): ReadonlyArray<Schedule> => {
  useScheduleWatch(hostKey === null ? NONE_KEYS : [hostKey]);

  return useStore(schedulesStore, (s) => (hostKey === null ? NONE : (s.byHost[hostKey] ?? NONE)));
};

const NONE_KEYS: ReadonlyArray<string> = [];

/** One Workspace's Schedules, in the Host's order (soonest first, paused and done last). */
export const workspaceSchedules = (
  schedules: ReadonlyArray<Schedule>,
  workspaceId: WorkspaceId
): ReadonlyArray<Schedule> => schedules.filter((s) => s.workspaceId === workspaceId);

/** The Schedule that started a session, if its Starter is one and it's still listed. */
export const startedBySchedule = (
  schedules: ReadonlyArray<Schedule>,
  starter: SessionData["starter"]
): Schedule | null => {
  if (!Predicate.isTagged(starter, "Schedule")) return null;

  return schedules.find((s) => s.id === starter.scheduleId) ?? null;
};
