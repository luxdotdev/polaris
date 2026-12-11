/**
 * Usage → By host (ENG-1206): each Host's tokens and cost over the range, as By constellation
 * shows constellations; choosing a row narrows the page to that Host, and the footer goes back.
 */
import {
  ChevronDownIcon,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  SettingsButton,
  SettingsCard,
  SettingsWell,
} from "@polaris/ui";
import type { ReactNode } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp } from "../../../shell/hooks.ts";
import { ColourSquare } from "../../machines/page/parts.tsx";
import type { HostSpend } from "../model/byHost.ts";
import { addCost, compactTokens, costLabel, NO_COST } from "../model/usage.ts";
import { HostQuery } from "./usageQueries.ts";

const BAR = 240;

const ALL = "";

const HEAD = "text-text-subtle font-mono text-[10px] leading-3 tracking-[0.06em] uppercase";

const MONO = "text-text-subtle shrink-0 text-right font-mono text-[12px] leading-4 tabular";

/** A Host's label and colour by key, from the Hosts the app knows. */
export const useHostLabels = () => {
  const hosts = useApp((s) => s.hosts);

  return (key: string): Pick<HostView, "label" | "colour"> =>
    hosts.find((h) => h.key === key) ?? { label: key, colour: null };
};

/** The page's scope pill as a choice: All hosts or one Host that reports Usage. */
export const HostFilter = ({
  hosts,
  value,
  onChange,
}: {
  readonly hosts: ReadonlyArray<string>;
  readonly value: string | null;
  readonly onChange: (key: string | null) => void;
}) => {
  const labelOf = useHostLabels();
  const current = value === null ? "All hosts" : labelOf(value).label;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Host: ${current}`}
        data-testid="usage-host-filter"
        className="-mx-3 flex h-7 cursor-default items-center gap-1.5 rounded-full px-3"
      >
        {current}
        <ChevronDownIcon size={10} className="text-text-subtle" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={value ?? ALL}
          onValueChange={(key) => onChange(key === ALL ? null : key)}
        >
          <DropdownMenuRadioItem value={ALL}>All hosts</DropdownMenuRadioItem>
          {hosts.map((key) => (
            <DropdownMenuRadioItem key={key} value={key}>
              {labelOf(key).label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** A Host's figures, or why it has none for the range yet: never a 0 it didn't say. */
const Figures = ({ spend, query }: { readonly spend: HostSpend; readonly query: HostQuery }) =>
  HostQuery.$match(query, {
    Loading: () => <span className={`${MONO} w-[174px]`}>Reading…</span>,
    Failed: ({ message }) => (
      <span className={`${MONO} w-[174px]`} title={message}>
        Couldn't read
      </span>
    ),
    Answered: () => (
      <>
        <span className={`${MONO} w-16`} data-testid="host-tokens">
          {compactTokens(spend.tokens)}
        </span>
        <span className={`${MONO} text-text-strong w-[110px] font-medium`}>
          {costLabel(spend.cost)}
        </span>
      </>
    ),
  });

const Row = ({
  spend,
  query,
  label,
  colour,
  width,
  chosen,
  onChoose,
}: {
  readonly spend: HostSpend;
  readonly query: HostQuery;
  readonly label: string;
  readonly colour: string | null;
  readonly width: number;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}): ReactNode => (
  <button
    type="button"
    aria-pressed={chosen}
    onClick={onChoose}
    data-testid="usage-host"
    className={cn(
      "px-panel flex cursor-default items-center gap-3 py-3 text-left",
      chosen ? "bg-fill-selected" : "hover:bg-fill-hover"
    )}
  >
    <span className="flex w-[260px] shrink-0 items-center gap-2">
      <ColourSquare colour={colour} size={8} />
      <span className="text-body text-text-default truncate">{label}</span>
    </span>
    <span className="flex min-w-0 flex-1 items-center">
      <span
        aria-hidden
        className="bg-text-subtle h-2 shrink-0 rounded-[2px]"
        style={{ width: Math.max(4, Math.round(width)) }}
        data-testid="host-tokens-bar"
      />
    </span>
    <Figures spend={spend} query={query} />
  </button>
);

export const UsageByHost = ({
  rows,
  queries,
  days,
  chosen,
  onChoose,
}: {
  readonly rows: ReadonlyArray<HostSpend>;
  /** Each Host's query for the range: a row still reading or failed says so. */
  readonly queries: Readonly<Record<string, HostQuery>>;
  readonly days: number;
  /** The Host the page is narrowed to, or null for All hosts. */
  readonly chosen: string | null;
  readonly onChoose: (key: string | null) => void;
}) => {
  const labelOf = useHostLabels();
  const largest = Math.max(0, ...rows.map((r) => r.tokens));
  const spent = rows.reduce((c, r) => addCost(c, r.cost), NO_COST);
  const tokens = rows.reduce((n, r) => n + r.tokens, 0);

  return (
    <SettingsCard
      title="By host"
      aside={`Every harness on each host, last ${days} days`}
      status={`${rows.length} hosts · ${compactTokens(tokens)} tokens · ${costLabel(spent)}`}
      action={
        chosen === null ? undefined : (
          <SettingsButton onClick={() => onChoose(null)}>Show all hosts</SettingsButton>
        )
      }
      data-testid="usage-by-host"
    >
      <SettingsWell>
        <div className="px-panel flex items-center gap-3 py-2">
          <span className={`${HEAD} w-[260px] shrink-0`}>Host</span>
          <span className={`${HEAD} flex-1`}>Share of tokens</span>
          <span className={`${HEAD} w-16 text-right`}>Tokens</span>
          <span className={`${HEAD} w-[110px] text-right`}>Cost</span>
        </div>
        {rows.map((spend) => {
          const host = labelOf(spend.key);

          return (
            <Row
              key={spend.key}
              spend={spend}
              query={queries[spend.key] ?? HostQuery.Loading()}
              label={host.label}
              colour={host.colour}
              width={largest === 0 ? 0 : (spend.tokens / largest) * BAR}
              chosen={chosen === spend.key}
              onChoose={() => onChoose(chosen === spend.key ? null : spend.key)}
            />
          );
        })}
      </SettingsWell>
    </SettingsCard>
  );
};
