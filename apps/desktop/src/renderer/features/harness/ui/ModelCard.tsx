/**
 * The model picker's wells (DESIGN.md, Menus and popovers; Paper X-F 01): the Models, then
 * effort as a full-width track, fast mode and the Plan Limits.
 */
import { type HarnessKind, planLimitKey } from "@polaris/protocol";
import {
  Badge,
  CheckIcon,
  ChevronRightIcon,
  cn,
  EffortTrack,
  harnessHue,
  KICKER,
  SegmentedControl,
  SunriseIcon,
} from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { useNow } from "../../../shell/useNow.ts";
import { useHarnessRunning, usePlanLimits } from "../live.ts";
import {
  freshness,
  leftCells,
  leftPhrase,
  type LimitData,
  limitsFor,
  shortDuration,
  windowName,
} from "../model/limits.ts";
import { DaybreakRow as DaybreakView } from "../model/daybreak.ts";
import { ModelsView } from "../model/listing.ts";
import { effortFor, effortNote, type ModelData, shortlist } from "../model/models.ts";
import {
  accessBadge,
  type AccessData,
  DAYBREAK_ACCESS,
  filterModels,
  type ModelFilter,
  unavailableReason,
} from "../model/security.ts";

const ROW =
  "rounded-control flex h-8 w-full shrink-0 cursor-default items-center gap-2 px-2.5 text-left text-body outline-none hover:bg-fill-hover focus-visible:bg-fill-hover focus-visible:outline-starlight focus-visible:outline-2";

const DASHED = "border-hairline border-t border-dashed";

/** ↑/↓ move between the well's rows, as in a menu. */
const roveRows = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-row]")];
  const at = rows.findIndex((row) => row === document.activeElement);
  const next = rows[event.key === "ArrowDown" ? at + 1 : at - 1];

  if (next === undefined) return;
  event.preventDefault();
  next.focus();
};

/** An access badge: neutral, outlined so it still reads on the selected row's fill. */
export const AccessBadge = ({ children }: { readonly children: string }) => (
  <Badge className="border-hairline border bg-transparent" data-testid="access-badge">
    {children}
  </Badge>
);

/** Daybreak's badge: the rising sun (as Codex marks it), then its words. */
export const DaybreakBadge = ({ children }: { readonly children: string }) => (
  <Badge className="border-hairline gap-1 border bg-transparent" data-testid="access-badge">
    <SunriseIcon size={12} />
    {children}
  </Badge>
);

const badgeOf = (badge: string | null) => {
  if (badge === null) return null;

  return badge === DAYBREAK_ACCESS ? (
    <DaybreakBadge>{badge}</DaybreakBadge>
  ) : (
    <AccessBadge>{badge}</AccessBadge>
  );
};

const ModelRow = ({
  model,
  access,
  withoutDaybreak,
  checked,
  onPick,
}: {
  readonly model: ModelData;
  readonly access: AccessData;
  readonly withoutDaybreak: boolean;
  readonly checked: boolean;
  readonly onPick: () => void;
}) => {
  const badge = accessBadge(model, access, withoutDaybreak);
  const reason = unavailableReason(model, access);
  const reasonId = useId();

  if (reason !== null)
    return (
      <div
        role="radio"
        aria-checked={false}
        aria-disabled
        aria-describedby={reasonId}
        tabIndex={-1}
        data-row=""
        className={cn(ROW, "h-auto flex-col items-start gap-0 py-1.5 hover:bg-transparent")}
        data-testid="model-option"
      >
        <span className="text-text-faint w-full truncate" title={model.name}>
          {model.name}
        </span>
        <span id={reasonId} className="text-caption text-text-subtle">
          {reason}
        </span>
      </div>
    );

  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      data-row=""
      data-selected={checked ? "" : undefined}
      className={cn(ROW, checked ? "bg-fill-selected text-text-strong" : "text-text-default")}
      onClick={onPick}
      data-testid="model-option"
    >
      <span className="min-w-0 flex-1 truncate" title={model.name}>
        {model.name}
      </span>
      {model.isDefault ? <span className={KICKER}>default</span> : null}
      {badgeOf(badge)}
      <span className="flex w-4 shrink-0 justify-center">
        {checked ? <CheckIcon size={14} /> : null}
      </span>
    </button>
  );
};

const FILTERS = [
  { value: "all", label: "All" },
  { value: "security", label: "Security" },
] as const;

export interface ModelsWellProps {
  /** Whose Models: the shortlist is per Harness. */
  readonly harness: string;
  readonly shown: string | null;
  readonly access: AccessData;
  /** No Daybreak switch here, so no "Daybreak access" badge either. */
  readonly withoutDaybreak?: boolean | undefined;
  /** The remembered filter; left out when the Harness lists no security Model. */
  readonly filter?:
    | { readonly value: ModelFilter; readonly onChange: (next: ModelFilter) => void }
    | undefined;
  readonly note?: string | undefined;
  /** Blocked, loading, failed or listed: one line at most, and the list only when listed. */
  readonly view: ModelsView;
  readonly onPick: (model: ModelData) => void;
  readonly onRefresh: () => void;
  readonly onOtherHarnesses: () => void;
}

const Line = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-caption text-text-subtle px-2.5 py-1.5">{children}</p>
);

/** The view's one line above the list, if any. */
const statusLine = (view: ModelsView): string | null =>
  ModelsView.$match(view, {
    Blocked: ({ reason }) => reason,
    Loading: () => "Loading…",
    Failed: ({ error }) => error,
    Listed: ({ models, refreshing, error }) => {
      if (refreshing) return "Refreshing…";

      if (error !== null) return `Couldn't refresh: ${error}`;

      return models.length === 0 ? "No models listed" : null;
    },
  });

/** The Models: the newest four, the rest behind "More models", then refresh and setup. */
export const ModelsWell = (props: ModelsWellProps) => {
  const { harness, shown, access, withoutDaybreak = false, filter, onPick } = props;
  // The list is the view's: a listing with none, or none yet, renders no radiogroup.
  const models = ModelsView.$is("Listed")(props.view) ? props.view.models : [];
  const { top, more } = shortlist(harness, filterModels(filter?.value ?? "all", models));
  // A pick from the longer list keeps it open.
  const [expanded, setExpanded] = useState(() => more.some((m) => m.id === shown));
  const line = statusLine(props.view);
  const listed = ModelsView.$is("Listed")(props.view);
  const rows = top.length + more.length > 0;

  return (
    <div className="flex flex-col p-1" onKeyDown={roveRows}>
      {filter === undefined || !listed ? null : (
        <div className="flex px-1.5 pt-1 pb-1.5">
          <SegmentedControl
            variant="well"
            aria-label="Show models"
            options={FILTERS}
            value={filter.value}
            onValueChange={filter.onChange}
          />
        </div>
      )}
      {props.note === undefined ? null : <Line>{props.note}</Line>}
      {line === null ? null : <Line>{line}</Line>}
      {rows ? (
        <div role="radiogroup" aria-label="Model" className="flex flex-col gap-px">
          {top.map((m) => (
            <ModelRow
              key={m.id}
              model={m}
              access={access}
              withoutDaybreak={withoutDaybreak}
              checked={m.id === shown}
              onPick={() => onPick(m)}
            />
          ))}
          {more.length === 0 ? null : (
            <button
              type="button"
              data-row=""
              aria-expanded={expanded}
              className={cn(ROW, "text-text-subtle")}
              onClick={() => setExpanded((open) => !open)}
              data-testid="more-models"
            >
              <span className="flex-1">More models</span>
              <ChevronRightIcon
                size={14}
                className={cn("transition-transform duration-120", expanded && "rotate-90")}
              />
            </button>
          )}
          {expanded
            ? more.map((m) => (
                <ModelRow
                  key={m.id}
                  model={m}
                  access={access}
                  withoutDaybreak={withoutDaybreak}
                  checked={m.id === shown}
                  onPick={() => onPick(m)}
                />
              ))
            : null}
        </div>
      ) : null}
      <div className={cn(DASHED, "mt-1 flex pt-1")}>
        <button
          type="button"
          data-row=""
          className={cn(ROW, "text-caption text-text-subtle flex-1")}
          onClick={props.onRefresh}
          data-testid="refresh-models"
        >
          Refresh models
        </button>
        <button
          type="button"
          data-row=""
          className={cn(ROW, "text-caption text-text-subtle w-auto")}
          onClick={props.onOtherHarnesses}
          data-testid="other-harnesses"
        >
          Other harnesses…
        </button>
      </div>
    </div>
  );
};

const capital = (level: string) => level.charAt(0).toUpperCase() + level.slice(1);

const EffortSection = ({
  harness,
  model,
  effort,
  onStage,
  onSend,
}: {
  readonly harness: HarnessKind;
  readonly model: ModelData;
  readonly effort: string | null;
  readonly onStage: (effort: string) => void;
  readonly onSend: () => void;
}) => {
  const level = effortFor(model, effort);
  const index = Math.max(0, model.efforts.indexOf(level ?? ""));
  const note = effortNote(harnessHue(harness).name, model);

  return (
    <div className="flex flex-col gap-2 px-3.5 pt-3 pb-3" data-testid="effort-bar">
      <div className="flex items-baseline">
        <span className="text-body text-text-default flex-1">Effort</span>
        <span className="text-caption text-text-subtle" data-testid="effort-level">
          {level === null ? null : capital(level)}
        </span>
      </div>
      <EffortTrack
        levels={model.efforts}
        value={index}
        hue={harness}
        onChange={(i) => onStage(model.efforts[i] ?? "")}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          onSend();
        }}
      />
      {note === null ? null : <p className="text-caption text-text-subtle">{note}</p>}
    </div>
  );
};

const FastIcon = () => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    aria-hidden="true"
  >
    <path d="M13 2 4 14h7l-1 8 10-12h-7l1-8Z" />
  </svg>
);

export { FastIcon };

const FastRow = ({
  harness,
  available,
  on,
  onToggle,
}: {
  readonly harness: HarnessKind;
  readonly available: boolean;
  readonly on: boolean;
  readonly onToggle: (on: boolean) => void;
}) => {
  if (harness === "codex" && !available) return null;
  const offered = harness === "codex";

  return (
    <label
      className={cn(
        DASHED,
        "flex items-center gap-2.5 px-3.5 py-2.5",
        offered ? "text-text-default" : "text-text-faint"
      )}
    >
      <input
        type="checkbox"
        className="accent-text-strong size-3.5"
        checked={offered && on}
        disabled={!offered}
        onChange={(event) => onToggle(event.currentTarget.checked)}
        data-testid="fast-mode-toggle"
      />
      <FastIcon />
      <span className="text-body flex-1">Fast mode</span>
      <span className="text-caption text-text-subtle">
        {offered ? "Faster, higher usage cost" : "Codex only"}
      </span>
    </label>
  );
};

/** Daybreak for the session: a switch on a Model that takes it, else off with why. */
const DaybreakRow = ({
  view,
  onToggle,
}: {
  readonly view: DaybreakView;
  readonly onToggle: (on: boolean) => void;
}) => {
  const reasonId = useId();

  if (DaybreakView.$is("Hidden")(view)) return null;
  const reason = DaybreakView.$is("Refused")(view) ? view.reason : null;
  // A session that lost access while on Daybreak can still turn it off, and only off.
  const on = view.on;

  return (
    <label
      className={cn(
        DASHED,
        "flex items-center gap-2.5 px-3.5 py-2.5",
        reason === null ? "text-text-default" : "text-text-faint"
      )}
    >
      <input
        type="checkbox"
        role="switch"
        aria-checked={on}
        className="accent-text-strong size-3.5 shrink-0"
        checked={on}
        disabled={reason !== null && !on}
        aria-describedby={reason === null ? undefined : reasonId}
        onChange={(event) => onToggle(event.currentTarget.checked)}
        data-testid="daybreak-toggle"
      />
      <SunriseIcon size={14} />
      <span className="text-body flex-1">Daybreak</span>
      <span id={reasonId} className="text-caption text-text-subtle min-w-0 text-right">
        {reason ?? "Security access for this session"}
      </span>
    </label>
  );
};

const TICKS = 48;

/** A window's share left as ticks, each fifth taller, the edge marked: full ones are what's left. */
const LimitMeter = ({ usedPercent }: { readonly usedPercent: number }) => {
  const full = leftCells(usedPercent, TICKS);

  return (
    <svg
      width={TICKS * 6}
      height={14}
      viewBox={`0 0 ${TICKS * 6} 14`}
      aria-hidden
      className="block max-w-full [shape-rendering:crispEdges]"
    >
      {Array.from({ length: TICKS }, (_, i) => (
        <rect
          // Ticks are positional.
          key={i}
          x={i * 6}
          y={i % 5 === 0 ? 2 : 6}
          width={2}
          height={i % 5 === 0 ? 12 : 8}
          className={i < full ? "fill-text-default" : "fill-text-faint opacity-40"}
        />
      ))}
      {full > 0 && full < TICKS ? (
        <rect x={full * 6 - 3} y={0} width={2} height={14} className="fill-text-strong" />
      ) : null}
    </svg>
  );
};

const LimitRow = ({ limit, now }: { readonly limit: LimitData; readonly now: number }) => {
  const reset =
    limit.resetsAt === null ? null : `resets in ${shortDuration(Date.parse(limit.resetsAt) - now)}`;

  const value =
    limit.status === "reached"
      ? "limit reached"
      : [
          limit.status === "warning" ? "nearly reached" : null,
          limit.usedPercent === null ? null : leftPhrase(limit.usedPercent),
        ]
          .filter((p) => p !== null)
          .join(" · ");

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <span className="text-body text-text-default">{windowName(limit)}</span>
        <span className="text-body text-text-strong tabular flex-1 font-medium">{value}</span>
        {reset === null ? null : (
          <span className="text-text-subtle font-mono text-[11px] leading-[14px]">{reset}</span>
        )}
      </div>
      {limit.usedPercent === null ? null : <LimitMeter usedPercent={limit.usedPercent} />}
    </div>
  );
};

const Limits = ({
  hostKey,
  harness,
}: {
  readonly hostKey: string;
  readonly harness: HarnessKind;
}) => {
  const limits = limitsFor(usePlanLimits(hostKey), harness);
  const now = useNow(60_000);
  const running = useHarnessRunning(hostKey, harness);

  if (limits.length === 0) return null;
  const fresh = freshness(limits, now, running);

  return (
    <div className={cn(DASHED, "flex flex-col gap-3 px-3.5 pt-3 pb-3.5")} data-testid="plan-limits">
      {limits.map((l) => (
        <LimitRow key={planLimitKey(l)} limit={l} now={now} />
      ))}
      {fresh === null ? null : <span className={KICKER}>{fresh}</span>}
    </div>
  );
};

export interface SettingsWellProps {
  readonly hostKey: string;
  readonly harness: HarnessKind;
  readonly model: ModelData | undefined;
  readonly effort: string | null;
  readonly fastAvailable: boolean;
  readonly fast: boolean;
  readonly onEffort: (effort: string) => void;
  readonly onFast: (on: boolean) => void;
  readonly daybreak: DaybreakView;
  readonly onDaybreak: (on: boolean) => void;
  readonly onSend: () => void;
}

/** Effort, fast mode, Daybreak and the Plan Limits; what isn't there for this Harness is left out. */
export const SettingsWell = (props: SettingsWellProps) => {
  const { model } = props;
  const effort = model !== undefined && model.efforts.length > 0;

  return (
    <div className="flex flex-col [&>:first-child]:border-t-0">
      {effort ? (
        <EffortSection
          harness={props.harness}
          model={model}
          effort={props.effort}
          onStage={props.onEffort}
          onSend={props.onSend}
        />
      ) : null}
      <FastRow
        harness={props.harness}
        available={props.fastAvailable}
        on={props.fast}
        onToggle={props.onFast}
      />
      <DaybreakRow view={props.daybreak} onToggle={props.onDaybreak} />
      <Limits hostKey={props.hostKey} harness={props.harness} />
    </div>
  );
};
