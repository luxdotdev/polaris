/**
 * The host page's Schedules card (ENG-1512, ADR 0145): how many active Schedules the agents of
 * one Starter chain may hold on this host (`schedules.agentLimit`). The user's own don't count.
 */
import { DEFAULT_SCHEDULE_AGENT_LIMIT } from "@polaris/protocol";
import { SettingsCard, SettingsStepperRow, SettingsWell } from "@polaris/ui";
import { useCallback, useEffect, useState } from "react";
import { polaris } from "../../bridge.ts";
import { showRefusal } from "../../session/dispatch.ts";

/** The most the stepper offers; the Daemon takes any count. */
export const SCHEDULE_LIMIT_MAX = 100;

/** What the count means, or that agents can't make any at 0. */
export const scheduleLimitCaption = (limit: number) =>
  limit === 0
    ? "Agents can't make schedules on this host; yours still run"
    : "Counted across an agent session and the sessions it started; yours aren't counted";

const useAgentLimit = (hostKey: string) => {
  const [limit, setLimit] = useState<number | null>(null);

  useEffect(() => {
    let live = true;

    void polaris()
      .request("schedules.hostSettings", { hostKey })
      .then((answer) => {
        if (live && answer.ok) setLimit(answer.value.agentLimit);
      });

    return () => {
      live = false;
    };
  }, [hostKey]);

  const change = useCallback(
    async (next: number) => {
      const was = limit;

      setLimit(next);
      const answer = await polaris().request("schedules.setAgentLimit", { hostKey, limit: next });

      if (answer.ok) return;
      setLimit(was);
      showRefusal("Couldn't change the schedule limit", answer.error, hostKey);
    },
    [hostKey, limit]
  );

  return { limit, change };
};

export const ScheduleLimitCard = ({ hostKey }: { readonly hostKey: string }) => {
  const { limit, change } = useAgentLimit(hostKey);

  if (limit === null) return null;

  return (
    <SettingsCard
      title="Schedules"
      status={`DEFAULT ${DEFAULT_SCHEDULE_AGENT_LIMIT} · ONLY YOU CAN CHANGE IT`}
      data-testid="schedule-limit-card"
    >
      <SettingsWell>
        <SettingsStepperRow
          title="Active schedules agents may hold"
          caption={scheduleLimitCaption(limit)}
          value={limit}
          min={0}
          max={SCHEDULE_LIMIT_MAX}
          onChange={(next) => void change(next)}
        />
      </SettingsWell>
    </SettingsCard>
  );
};
