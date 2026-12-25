/** Settings → Usage's "Plan limit checks" card: each Host's `usage.planLimitTools` (V-29). */
import { SettingsCard, SettingsToggleRow, SettingsWell } from "@polaris/ui";
import { ToolsRow, toolsCaption, toolsOn } from "../model/planLimitTools.ts";
import { setPlanLimitTools } from "../planLimitTools.ts";
import { useHostLabels } from "./UsageByHost.tsx";

export const PlanLimitToolsCard = ({
  rows,
}: {
  readonly rows: ReadonlyArray<readonly [hostKey: string, row: ToolsRow]>;
}) => {
  const labelOf = useHostLabels();

  return (
    <SettingsCard title="Plan limit checks" data-testid="usage-limit-tools">
      <SettingsWell>
        {rows.map(([key, row]) => {
          const { label } = labelOf(key);

          return (
            <SettingsToggleRow
              key={key}
              title="Check plan limits"
              caption={toolsCaption(row, label)}
              checked={toolsOn(row)}
              disabled={!ToolsRow.$is("Switch")(row)}
              onCheckedChange={(on) => void setPlanLimitTools(key, label, on)}
            />
          );
        })}
      </SettingsWell>
    </SettingsCard>
  );
};
