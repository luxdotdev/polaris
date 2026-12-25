/**
 * The Plan limits card's "Checks" menu: per Host, whether it runs the installed tools that report
 * Plan Limits (V-29), and under it CodexBar's own switch where CodexBar is found (ADR 0128).
 */
import {
  ChevronDownIcon,
  InstrumentPopoverContent,
  Popover,
  PopoverTrigger,
  SettingsButton,
  SettingsToggleRow,
} from "@polaris/ui";
import { Match } from "effect";
import { ColourSquare } from "../../machines/page/parts.tsx";
import type { CodexBarError, CodexBarSwitch } from "../model/byHost.ts";
import { ToolsRow, toolsCaption, toolsOn } from "../model/planLimitTools.ts";
import { setPlanLimitTools } from "../planLimitTools.ts";
import { useHostLabels } from "./UsageByHost.tsx";

const codexBarErrorText = (error: CodexBarError, host: string) =>
  Match.value(error).pipe(
    Match.discriminator("kind")("read", () => `Couldn't read this setting from ${host}`),
    Match.discriminator("kind")("write", ({ message }) => `Couldn't save on ${host}: ${message}`),
    Match.exhaustive
  );

interface CodexBarProps {
  readonly codexbar: ReadonlyArray<CodexBarSwitch>;
  readonly onCodexbar: (hostKey: string, enabled: boolean) => void;
}

const HostChecks = ({
  hostKey,
  row,
  codexbar,
  onCodexbar,
}: CodexBarProps & { readonly hostKey: string; readonly row: ToolsRow }) => {
  const { label, colour } = useHostLabels()(hostKey);
  const caption = toolsCaption(row);
  const on = toolsOn(row);
  const bar = codexbar.find((s) => s.key === hostKey);

  return (
    <div data-testid="usage-limit-host">
      <SettingsToggleRow
        title={
          <span className="flex items-center gap-3.5">
            <ColourSquare colour={colour} size={10} />
            <span className="sr-only">Check plan limits on </span>
            <span className="truncate">{label}</span>
          </span>
        }
        caption={caption === null ? undefined : <span className="pl-6">{caption}</span>}
        checked={on}
        disabled={!ToolsRow.$is("Switch")(row)}
        onCheckedChange={(next) => void setPlanLimitTools(hostKey, label, next)}
      />
      {bar === undefined ? null : (
        <SettingsToggleRow
          nested
          wrap
          dimmed={!on}
          className="pt-0"
          title="Read limits from CodexBar"
          caption={
            bar.error === null ? undefined : (
              <span role="alert">{codexBarErrorText(bar.error, label)}</span>
            )
          }
          checked={bar.checked}
          disabled={bar.disabled || !on}
          onCheckedChange={(next) => onCodexbar(hostKey, next)}
        />
      )}
    </div>
  );
};

export const PlanLimitChecks = ({
  rows,
  ...codexbar
}: CodexBarProps & {
  readonly rows: ReadonlyArray<readonly [hostKey: string, row: ToolsRow]>;
}) => (
  <Popover>
    <PopoverTrigger asChild>
      <SettingsButton data-testid="usage-limit-checks" aria-label="Plan limit checks">
        Checks
        <ChevronDownIcon size={10} className="text-text-subtle" />
      </SettingsButton>
    </PopoverTrigger>
    <InstrumentPopoverContent
      align="end"
      aria-label="Plan limit checks"
      className="w-[340px]"
      data-testid="usage-limit-tools"
      header={{ title: "Check plan limits" }}
      wells={[
        <div key="hosts" className="divide-hairline flex flex-col divide-y">
          {rows.map(([key, row]) => (
            <HostChecks key={key} hostKey={key} row={row} {...codexbar} />
          ))}
        </div>,
      ]}
      footer={{ status: "Runs tools like agy and CodexBar on the host" }}
    />
  </Popover>
);
