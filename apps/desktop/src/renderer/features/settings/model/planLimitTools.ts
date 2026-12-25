/**
 * Settings → Usage's "Check plan limits" (V-29): whether a Host runs the installed tools that report
 * Plan Limits. What each Host's row shows, from its `usage.planLimitTools` and Connection State.
 */
import { RefusableView } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";

export interface PlanLimitTools {
  readonly planLimitTools: boolean;
}

export type PlanLimitToolsView = RefusableView<PlanLimitTools, IpcError>;

export type ToolsRow = Data.TaggedEnum<{
  Reading: Record<never, never>;
  Switch: { readonly on: boolean };
  /** The read failed; `last` is what the Host held before, null when it was never read. */
  Unread: { readonly last: boolean | null };
  /** An older Daemon: it runs the tools it finds, and has no setting to stop them. */
  TooOld: Record<never, never>;
  Away: { readonly last: boolean | null };
}>;

export const ToolsRow = Data.taggedEnum<ToolsRow>();

const lastOf = (last: Option.Option<PlanLimitTools>) =>
  Option.getOrNull(Option.map(last, (held) => held.planLimitTools));

export const toolsRowOf = (view: PlanLimitToolsView): ToolsRow =>
  RefusableView.$match(view, {
    Loading: () => ToolsRow.Reading(),
    Empty: () => ToolsRow.Reading(),
    Ready: ({ value }) => ToolsRow.Switch({ on: value.planLimitTools }),
    Failed: ({ last }) => ToolsRow.Unread({ last: lastOf(last) }),
    Refused: () => ToolsRow.TooOld(),
    Away: ({ last }) => ToolsRow.Away({ last: lastOf(last) }),
  });

/** The switch's position: on until the Host says otherwise, as its Daemon starts. */
export const toolsOn = (row: ToolsRow): boolean =>
  ToolsRow.$match(row, {
    Reading: () => true,
    Switch: ({ on }) => on,
    Unread: ({ last }) => last !== false,
    TooOld: () => true,
    Away: ({ last }) => last !== false,
  });

export const toolsCaption = (row: ToolsRow, host: string): string =>
  ToolsRow.$match(row, {
    Reading: () => `Runs tools like agy and CodexBar on ${host}`,
    Switch: () => `Runs tools like agy and CodexBar on ${host}`,
    Unread: () => `Couldn't read this setting from ${host}`,
    TooOld: () => `${host} needs a newer daemon to turn this off`,
    Away: () => `${host} isn't connected`,
  });

/** "Plan limit checks are off on Vega Studio and Linux VM"; null while every Host checks. */
export const checksOffLine = (hosts: ReadonlyArray<string>): string | null =>
  hosts.length === 0
    ? null
    : `Plan limit checks are off on ${new Intl.ListFormat("en").format(hosts)}`;
