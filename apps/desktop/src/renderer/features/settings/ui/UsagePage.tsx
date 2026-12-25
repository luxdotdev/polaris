/**
 * Settings → Usage (DESIGN.md, SR-05): Plan limits (every provider, per account; the CodexBar
 * switch on Hosts where it is found) and Tokens over 7 / 30 / 90 days as in 0.5.0
 * (`UsageTokens.tsx`), then By host (`UsageByHost.tsx`) and By constellation
 * (`UsageByConstellation.tsx`). With two Hosts or more, the scope pill narrows it all to one Host.
 */
import {
  cn,
  Dither,
  hueVar,
  InstrumentCard,
  SettingsCard,
  SettingsPage,
  SettingsToggleRow,
  SettingsWell,
  Tile,
} from "@polaris/ui";
import { Match } from "effect";
import { useMemo, useState } from "react";
import { useApp } from "../../../shell/hooks.ts";
import { useNow } from "../../../shell/useNow.ts";
import { useRunningHarnesses } from "../../harness/index.ts";
import {
  byHost,
  chosenHost,
  type CodexBarError,
  type CodexBarSwitch,
  scopeOf,
} from "../model/byHost.ts";
import { checksOffLine, toolsOn } from "../model/planLimitTools.ts";
import {
  type LimitRow,
  type LimitWindow,
  limitRows,
  METER_CELLS,
  providerCount,
  VISIBLE_PROVIDERS,
} from "../model/planLimits.ts";
import { sectionInfo } from "../model/sections.ts";
import { pricedEstimate, type RangeDays, usageSummary } from "../model/usage.ts";
import { usePlanLimitTools } from "../planLimitTools.ts";
import { PlanLimitToolsCard } from "./PlanLimitTools.tsx";
import { UsageByConstellation } from "./UsageByConstellation.tsx";
import { HostFilter, UsageByHost, useHostLabels } from "./UsageByHost.tsx";
import { CARD_CAPTION, TokensCard } from "./UsageTokens.tsx";
import { HostQuery, PlanLimitsBody, planLimitsBodyOf, scopeQueryOf } from "./usageQueries.ts";
import { useUsage } from "./useUsage.ts";

/** Paper S2's meter: 40 cells of 4×10px with 1px gaps. */
const CELL = 4;

const PITCH = CELL + 1;

const METER_WIDTH = METER_CELLS * PITCH - 1;

const cellFill = (hue: string, i: number, filled: number) =>
  i < filled ? hueVar(hue) : "light-dark(#0000000f, #ffffff12)";

/**
 * What's left as discrete cells: filled in the Harness hue, empty as faint
 * tracks. One SVG with crisp edges (`pixelated`), so the 1px gaps survive a
 * fractional x. The pace marker is one of the cells in `text-strong`, a pixel
 * taller each way: where the fill would end if used evenly. Never a signal colour.
 */
const Meter = ({
  hue,
  filled,
  pace,
}: {
  readonly hue: string;
  readonly filled: number;
  readonly pace: number | null;
}) => (
  <svg
    aria-hidden
    width={METER_WIDTH}
    height={12}
    viewBox={`0 0 ${METER_WIDTH} 12`}
    className="pixelated block shrink-0"
    data-testid="plan-meter"
    data-filled={filled}
    data-pace={pace ?? undefined}
  >
    {Array.from({ length: METER_CELLS }, (_, i) =>
      i === pace ? (
        <rect
          key={i}
          x={i * PITCH}
          width={CELL}
          height={12}
          style={{ fill: "var(--color-text-strong)" }}
        />
      ) : (
        <rect
          key={i}
          x={i * PITCH}
          y={1}
          width={CELL}
          height={10}
          style={{ fill: cellFill(hue, i, filled) }}
        />
      )
    )}
  </svg>
);

const WindowCell = ({ hue, win }: { readonly hue: string; readonly win: LimitWindow }) => (
  <div
    className="flex min-w-0 flex-col gap-1.5"
    style={{ flex: `1 0 ${METER_WIDTH}px` }}
    data-testid="plan-window"
  >
    <div className="flex justify-between gap-2" style={{ maxWidth: METER_WIDTH }}>
      <span className="text-caption text-text-subtle truncate">{win.label}</span>
      <span className="text-caption text-text-default tabular shrink-0">{win.left ?? ""}</span>
    </div>
    <Meter hue={hue} filled={win.filledCells} pace={win.pace?.cell ?? null} />
    <span className="text-caption text-text-subtle flex flex-col">
      <span>{win.note}</span>
      {win.pace === null ? null : <span data-testid="plan-forecast">{win.pace.words}</span>}
      {win.pace?.sessions == null ? null : <span>{win.pace.sessions}</span>}
    </span>
  </div>
);

const ProviderTile = ({ hue }: { readonly hue: string }) => (
  <Tile hue={hue} size={28}>
    <Dither hue={hue} size={12} />
  </Tile>
);

const LimitRowView = ({ row }: { readonly row: LimitRow }) => (
  <div
    className={cn(
      "px-panel gap-section flex py-3.5",
      row.windows.length > 2 ? "items-start" : "items-center"
    )}
  >
    <div className="flex w-[184px] shrink-0 items-center gap-2.5">
      <ProviderTile hue={row.hue} />
      <span className="flex min-w-0 flex-col">
        <span className="text-label text-text-default truncate">{row.name}</span>
        <span className="text-caption text-text-subtle truncate">{row.caption}</span>
        {row.hosts === null ? null : (
          <span className="text-caption text-text-subtle truncate" data-testid="plan-hosts">
            {row.hosts}
          </span>
        )}
      </span>
    </div>
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      {/* Windows wrap to another line rather than clip: two fit beside the label, a third goes under. */}
      <div className="gap-x-section flex min-w-0 flex-wrap gap-y-3">
        {row.windows.map((win) => (
          <WindowCell key={win.key} hue={row.hue} win={win} />
        ))}
      </div>
      <span className="text-caption text-text-subtle" data-testid="plan-source">
        {row.source}
      </span>
    </div>
  </div>
);

/** OpenCode reports a limit only when a provider refuses work, so its absence needs saying (Paper S2). */
const OPENCODE_ASIDE = "OpenCode reports a limit only once you reach it";

const PlanLimits = ({
  rows,
  harnesses,
  heard,
  off,
}: {
  readonly rows: ReadonlyArray<LimitRow>;
  /** A Host in the scope was heard from, for any range: an empty list then means none. */
  readonly heard: boolean;
  /** Says which Hosts have their checks off; null when none does. */
  readonly off: string | null;
  /** Harnesses with Usage in the range. */
  readonly harnesses: ReadonlyArray<string>;
}) => {
  const quietOpenCode =
    harnesses.includes("opencode") && !rows.some((r) => r.provider === "opencode");

  const scrolls = providerCount(rows) > VISIBLE_PROVIDERS;

  const body = planLimitsBodyOf(heard, rows.length, off !== null);

  if (PlanLimitsBody.$is("Reading")(body)) return null;

  if (PlanLimitsBody.$is("Off")(body)) {
    return (
      <p className={CARD_CAPTION} data-testid="plan-limits-off">
        {off}. A harness still reports its limits as it runs.
      </p>
    );
  }

  if (PlanLimitsBody.$is("Empty")(body)) {
    return (
      <p className={CARD_CAPTION}>
        No plan limits reported yet. A harness reports its limits as it runs.
      </p>
    );
  }

  return (
    <InstrumentCard
      aria-label="Plan limits"
      className="w-full"
      header={{
        title: "Plan limits",
        control: <span className={CARD_CAPTION}>What's left in each window, counting down</span>,
      }}
      wells={[
        <div
          key="rows"
          className={cn(
            "divide-hairline flex flex-col divide-y",
            scrolls && "max-h-[520px] overflow-y-auto overscroll-contain"
          )}
          data-testid="plan-limit-rows"
          data-scrolls={scrolls}
          role={scrolls ? "region" : undefined}
          aria-label={scrolls ? "Plan limits by provider" : undefined}
        >
          {rows.map((row) => (
            <LimitRowView key={row.key} row={row} />
          ))}
        </div>,
      ]}
      footer={
        quietOpenCode || off !== null
          ? {
              status:
                off === null ? null : (
                  <span className={CARD_CAPTION} data-testid="plan-limits-off">
                    {off}
                  </span>
                ),
              action: quietOpenCode ? <span className={CARD_CAPTION}>{OPENCODE_ASIDE}</span> : null,
            }
          : undefined
      }
    />
  );
};

const codexBarErrorText = (error: CodexBarError, host: string) =>
  Match.value(error).pipe(
    Match.discriminator("kind")("read", () => `Couldn't read this setting from ${host}`),
    Match.discriminator("kind")("write", ({ message }) => `Couldn't save on ${host}: ${message}`),
    Match.exhaustive
  );

/** On unless the user turned it off; the Host keeps no value until then (ADR 0128). */
const CodexBarCard = ({
  switches,
  checksOff,
  onChange,
}: {
  readonly switches: ReadonlyArray<CodexBarSwitch>;
  /** Hosts whose plan limit checks are off: CodexBar isn't run there either way. */
  readonly checksOff: ReadonlySet<string>;
  readonly onChange: (hostKey: string, enabled: boolean) => void;
}) => {
  const labelOf = useHostLabels();

  if (switches.length === 0) return null;

  return (
    <SettingsCard title="CodexBar" data-testid="usage-codexbar">
      <SettingsWell>
        {switches.map((s) => (
          <SettingsToggleRow
            key={s.key}
            title="Read limits from CodexBar"
            caption={
              s.error === null ? (
                checksOff.has(s.key) ? (
                  checksOffLine([labelOf(s.key).label])
                ) : (
                  `Plan limits for every provider CodexBar tracks on ${labelOf(s.key).label}`
                )
              ) : (
                <span role="alert">{codexBarErrorText(s.error, labelOf(s.key).label)}</span>
              )
            }
            checked={s.checked}
            disabled={s.disabled || checksOff.has(s.key)}
            onCheckedChange={(on) => onChange(s.key, on)}
          />
        ))}
      </SettingsWell>
    </SettingsCard>
  );
};

const ScreenGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <rect x="1.5" y="2" width="9" height="6.5" rx="1" fill="none" stroke="currentColor" />
    <path d="M4 10.5h4" stroke="currentColor" strokeLinecap="round" />
  </svg>
);

export const UsagePage = () => {
  const [days, setDays] = useState<RangeDays>(30);
  const [host, setHost] = useState<string | null>(null);
  const data = useUsage(days);
  const now = useNow();
  const running = useRunningHarnesses();
  const info = sectionInfo("usage");
  const chosen = chosenHost(data.hosts, host);
  const scope = chosen === null ? data : scopeOf(data.hosts, chosen);
  const summary = usageSummary({ buckets: scope.buckets, days, now, estimate: pricedEstimate });

  const scopeKeys = chosen === null ? data.hosts.map((h) => h.key) : [chosen];
  const query = scopeQueryOf(scopeKeys.map((key) => data.queries[key] ?? HostQuery.Loading()));

  const several = data.hosts.length > 1;
  const labelOf = useHostLabels();
  const appHosts = useApp((s) => s.hosts);

  const tools = usePlanLimitTools(
    useMemo(() => {
      const shown = new Set(data.hosts.map((h) => h.key));

      return appHosts.filter((h) => shown.has(h.key));
    }, [appHosts, data.hosts])
  );

  const scopeTools = Object.entries(tools).filter(([key]) => scopeKeys.includes(key));
  const checksOff = scopeTools.flatMap(([key, row]) => (toolsOn(row) ? [] : [key]));

  const limitHosts = scope.limitHosts.map((h) => ({ ...h, label: labelOf(h.key).label }));

  const hostRows = useMemo(
    () => (several ? byHost({ hosts: data.hosts, days, now, estimate: pricedEstimate }) : []),
    [several, data.hosts, days, now]
  );

  return (
    <SettingsPage
      title={info.title}
      blurb="Tokens and estimated cost across hosts and harnesses."
      scope={
        several ? (
          <HostFilter hosts={data.hosts.map((h) => h.key)} value={chosen} onChange={setHost} />
        ) : (
          "All hosts"
        )
      }
      scopeIcon={<ScreenGlyph />}
    >
      {data.hostCount === 0 ? (
        <p className="text-caption text-text-subtle">No connected host reports usage yet.</p>
      ) : (
        <>
          <PlanLimits
            rows={limitRows(limitHosts, now, running)}
            harnesses={summary.harnesses}
            off={checksOffLine(checksOff.map((key) => labelOf(key).label))}
            heard={scopeKeys.some((key) => data.heard[key] === true)}
          />
          <PlanLimitToolsCard rows={scopeTools} />
          <CodexBarCard
            checksOff={new Set(checksOff)}
            switches={data.codexbar.filter((s) => chosen === null || s.key === chosen)}
            onChange={data.setCodexbar}
          />
          <TokensCard
            query={query}
            summary={summary}
            now={now}
            hostCount={scope.hostCount}
            indexing={scope.indexing}
            days={days}
            onDays={setDays}
          />
          {several ? (
            <UsageByHost
              rows={hostRows}
              queries={data.queries}
              days={days}
              chosen={chosen}
              onChoose={setHost}
            />
          ) : null}
          {summary.tokens === 0 ? null : (
            <UsageByConstellation
              buckets={scope.buckets}
              now={now}
              estimate={pricedEstimate}
              days={days}
              total={summary.cost}
            />
          )}
        </>
      )}
    </SettingsPage>
  );
};
