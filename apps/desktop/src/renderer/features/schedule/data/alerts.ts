/**
 * Schedule trouble as it happens (ADR 0145): each Host model's live alerts with their copy, for
 * the native banner (through the Needs You summary) and the in-app toast. Copy reads its day
 * words from the alert's own time, so it stays the same however late it is shown.
 */
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement, useEffect, useMemo, useRef } from "react";
import type { HostView } from "../../../../shared/api.ts";
import type { NeedsYouScheduleAlert } from "../../../../shared/needsYou.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import type { HostModel } from "../../../store/hostModel.ts";
import { alertCopy } from "../model/alerts.ts";
import { openScheduleById } from "./editing.ts";

/** Every Host's alerts whose Schedule is still listed, oldest first per Host. */
export const scheduleAlertsOf = ({
  hosts,
  models,
}: {
  readonly hosts: ReadonlyArray<Pick<HostView, "key">>;
  readonly models: Readonly<Record<string, HostModel | undefined>>;
}): Array<NeedsYouScheduleAlert> =>
  hosts.flatMap((host) => {
    const model = models[host.key];

    if (model === undefined) return [];

    return model.scheduleAlerts.flatMap((alert) => {
      const schedule = model.schedules.get(alert.scheduleId);

      if (schedule === undefined) return [];
      const workspace = model.workspaces.get(schedule.workspaceId)?.name ?? "";

      return [
        {
          hostKey: host.key,
          workspaceId: schedule.workspaceId,
          scheduleId: schedule.id,
          id: alert.id,
          ...alertCopy(alert, schedule, workspace, new Date(alert.at)),
        },
      ];
    });
  });

export const useScheduleAlerts = () => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);

  return useMemo(() => scheduleAlertsOf({ hosts, models }), [hosts, models]);
};

/** Mounted once in the app: a toast for each alert that arrives while it runs, never for older ones. */
export const ScheduleAlertToasts = () => {
  const alerts = useScheduleAlerts();
  const { openSchedules } = useShellActions();
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    const first = seen.current === null;
    const known = seen.current ?? new Set<string>();

    for (const alert of alerts) {
      if (known.has(alert.id)) continue;
      known.add(alert.id);

      if (first) continue;
      showToast({
        source: "starlight",
        icon: createElement(PixelFailedIcon, { size: 16 }),
        title: alert.title,
        message: `${alert.subtitle}. ${alert.body}`,
        action: {
          label: "Open schedule",
          onAction: () => openScheduleById({ openSchedules }, alert),
        },
      });
    }

    seen.current = known;
  }, [alerts, openSchedules]);

  return null;
};
