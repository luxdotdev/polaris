/**
 * Settings → Constellations (DESIGN.md, SR-04): what a new Constellation's workers start on, on
 * the Host picked at the top (each keeps its own, ENG-1724): a star chart over the rows per kind
 * of task; the Inspector's Harness and Model; the experimental Navigator; then how many workers
 * each host runs at once; then the permissions they inherit.
 */
import { DEFAULT_PERMISSION_MODE, type PermissionMode } from "@polaris/protocol";
import {
  hueVar,
  SettingsButton,
  SettingsCard,
  SettingsGrid,
  SettingsHostRow,
  SettingsPage,
  SettingsRow,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { RefusableView } from "@polaris/view-state";
import { Option } from "effect";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { showRefusal } from "../../session/dispatch.ts";
import { HostPicker, pickable } from "../editor/HostPicker.tsx";
import {
  hostDefaults,
  type HostDefaultsView,
  shownDefaults,
  useHostDefaults,
} from "../hostDefaults.ts";
import {
  alsoSet,
  choiceOf,
  type DefaultChange,
  type HostDefaults,
  type SelectionKey,
  selectionOf,
  startsOn,
} from "../model/constellationDefaults.ts";
import type { WorkerCap } from "../model/resources.ts";
import { harnessName } from "../model/reviewer.ts";
import { sectionInfo } from "../model/sections.ts";
import { useHostResources, WorkersFact, workersFactOf } from "../resources.ts";
import { useSessionDefault } from "../store.ts";
import { ReviewerChoice } from "./ReviewerChoice.tsx";
import { useModelHost } from "./ReviewerPage.tsx";
import { hasClientCapability } from "../../bridge.ts";

const ROLES: ReadonlyArray<{
  readonly role: Exclude<SelectionKey, "inspector" | "navigatorLead">;
  readonly title: string;
  readonly caption: string;
  /** What Automatic means here, said while the Host's value is Automatic. */
  readonly automatic: string;
}> = [
  {
    role: "backend",
    title: "Backend and infrastructure",
    caption: "Servers, APIs, data, tests and scripts",
    automatic: "Automatic uses the default below",
  },
  {
    role: "ui",
    title: "Frontend and design",
    caption: "Interfaces, components, styling, mockups and copy",
    automatic: "Automatic uses the default below",
  },
  {
    role: "defaults",
    title: "Default",
    caption: "Any kind of task left on Automatic",
    automatic: "Automatic uses the lead's harness and model",
  },
];

/** A role's two worker stars: lit, and a fainter one behind it (Paper SR-04's hero well). */
const RoleStars = ({ harness, x }: { readonly harness: string | null; readonly x: number }) => {
  // The lead's harness isn't known here, so a role left to it is neutral.
  const hue = harness === null ? "var(--color-text-subtle)" : hueVar(harness);
  const shade = `color-mix(in srgb, ${hue} 72%, black)`;

  return [28, 92].map((y, i) => (
    <g key={y} style={{ opacity: i === 0 ? 1 : 0.45 }}>
      <path d={`M${x - 6} ${y - 6}h12v2h2v8h-2v2h-12v-2h-2v-8h2z`} style={{ fill: hue }} />
      <path d={`M${x - 14} ${y - 1}h28v2h-28z`} style={{ fill: shade }} />
    </g>
  ));
};

const LABEL = "text-text-subtle absolute top-3.5 font-mono text-[10px] leading-3 tracking-[0.06em]";

/** The lead in the middle, each role's workers out to its side in its harness's hue. */
const StarChart = ({
  backend,
  ui,
}: {
  readonly backend: string | null;
  readonly ui: string | null;
}) => (
  <SettingsWell rows={false} className="relative h-[150px] items-center justify-center">
    <svg
      aria-hidden
      width={560}
      height={120}
      viewBox="0 0 560 120"
      className="pixelated shrink-0"
      data-testid="worker-chart"
    >
      <path
        d="M280 60L120 28M280 60L440 28M280 60L120 92M280 60L440 92"
        strokeDasharray="2 3"
        style={{ stroke: "var(--color-text-faint)", opacity: 0.5 }}
      />
      <path
        d="M276 50h8v4h4v4h4v4h-4v4h-4v4h-8v-4h-4v-4h-4v-4h4v-4h4z"
        style={{ fill: "var(--color-text-strong)" }}
      />
      <path
        d="M279 42h2v6h-2zM279 72h2v6h-2zM262 59h6v2h-6zM292 59h6v2h-6z"
        style={{ fill: "var(--color-text-subtle)" }}
      />
      <RoleStars harness={backend} x={120} />
      <RoleStars harness={ui} x={440} />
      <path
        d="M200 44h2v2h-2zM360 76h2v2h-2zM520 50h2v2h-2zM40 66h2v2h-2zM330 18h2v2h-2z"
        style={{ fill: "var(--color-text-faint)" }}
      />
    </svg>
    <span className={`${LABEL} left-[calc(50%-104px)] -translate-x-full`}>
      BACKEND AND INFRASTRUCTURE
    </span>
    <span className={`${LABEL} left-[calc(50%+104px)]`}>FRONTEND AND DESIGN</span>
    <span className="text-text-strong absolute bottom-3.5 font-mono text-[10px] leading-3 tracking-[0.06em]">
      LEAD
    </span>
  </SettingsWell>
);

/** Once the card is wide enough, the selects line up in columns across rows (SR-04). */
const ROLE_WELL =
  "@min-[640px]/workers:grid @min-[640px]/workers:grid-cols-[minmax(180px,1fr)_auto_auto_auto] @min-[640px]/workers:gap-x-3";

const ROLE_ROW = [
  "px-panel flex flex-wrap items-center gap-3 py-3",
  "@min-[640px]/workers:col-span-full @min-[640px]/workers:grid @min-[640px]/workers:grid-cols-subgrid",
  "@min-[640px]/workers:[&>div:nth-child(2)]:contents",
  "@min-[640px]/workers:[&_[data-slot=select-trigger]]:w-full @min-[640px]/workers:[&_[data-slot=select-trigger]]:justify-start",
  "@min-[640px]/workers:[&_[data-slot=select-trigger]>svg:last-child]:ml-auto",
].join(" ");

/** The Host on show and its defaults. */
interface Shown {
  readonly host: HostView;
  readonly defaults: HostDefaults;
}

const change = async (host: HostView, next: DefaultChange) => {
  const refusal = await hostDefaults.change(host.key, next);

  if (refusal !== null) showRefusal(`Couldn't save on ${host.label}`, refusal);
};

/** One `constellation.*` selection on the Host: its chips, and what they can't show. */
const SelectionRow = ({
  host,
  defaults,
  setting,
  title,
  caption,
  only,
}: Shown & {
  readonly setting: SelectionKey;
  readonly title: string;
  readonly caption: string;
  readonly only?: ReadonlyArray<string>;
}) => {
  const modelHost = useModelHost(host.key);
  const held = defaults[setting];
  const more = alsoSet(held);

  return (
    <div className={ROLE_ROW} data-testid="worker-role">
      <div className="flex min-w-[220px] flex-1 flex-col gap-0.5 @min-[640px]/workers:min-w-0">
        <span className="text-body text-text-default truncate">{title}</span>
        <span className="text-caption text-text-subtle">{caption}</span>
        {more === null ? null : <span className="text-caption text-text-subtle">{more}</span>}
      </div>
      <ReviewerChoice
        value={choiceOf(held)}
        onChange={(choice) => void change(host, { key: setting, value: selectionOf(choice, held) })}
        modelHost={modelHost}
        allowAuto
        {...(only === undefined ? {} : { only })}
      />
    </div>
  );
};

const OpenUsage = () => {
  const { openSettings } = useShellActions();

  return <SettingsButton onClick={() => openSettings("usage")}>Open usage</SettingsButton>;
};

const WorkersStartOn = ({ host, defaults }: Shown) => {
  return (
    <SettingsCard
      title="Workers start on"
      aside="By the kind of task · the lead's choice comes first"
      action={<OpenUsage />}
      data-testid="constellation-defaults"
      className="@container/workers"
    >
      <StarChart backend={startsOn(defaults, "backend")} ui={startsOn(defaults, "ui")} />
      <SettingsWell className={ROLE_WELL}>
        {ROLES.map(({ role, title, caption, automatic }) => (
          <SelectionRow
            key={role}
            host={host}
            defaults={defaults}
            setting={role}
            title={title}
            caption={choiceOf(defaults[role]) === null ? `${caption}. ${automatic}` : caption}
          />
        ))}
      </SettingsWell>
    </SettingsCard>
  );
};

/** The Harnesses whose driver holds an Inspector read-only to its checkout (ADR 0119). */
export const INSPECTOR_HARNESSES = ["claude", "codex"] as const;

/** Who reads a claim before the lead hears of it, on the tasks a lead marks (ADR 0119). */
const Inspector = ({ host, defaults }: Shown) => (
  <SettingsCard
    title="Inspector"
    aside="Reads a claim before the lead hears of it"
    data-testid="constellation-inspector"
    className="@container/workers"
  >
    <SettingsWell className={ROLE_WELL}>
      <SelectionRow
        host={host}
        defaults={defaults}
        setting="inspector"
        title="Inspectors start on"
        caption="For tasks a lead marks for inspection; Automatic uses the lead's harness and model"
        only={INSPECTOR_HARNESSES}
      />
    </SettingsWell>
  </SettingsCard>
);

/** The Harnesses whose driver can lead a Constellation (`constellationRoleFinding`). */
export const LEAD_HARNESSES = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "copilot",
  "cursor",
] as const;

/**
 * Experimental (ADR 0124): read when a constellation starts, so running ones keep their mode.
 * Its lead is a new session, started on the Harness and Model chosen here (ADR 0130).
 */
const Navigator = ({ host, defaults }: Shown) => (
  <SettingsCard
    title="Navigator"
    aside="Experimental"
    data-testid="constellation-navigator"
    className="@container/workers"
  >
    <SettingsWell>
      <SettingsToggleRow
        title="Start constellations with a navigator"
        caption="The session that starts a constellation watches its lead and brings you only what needs you. Applies when a constellation starts; running ones keep their mode."
        checked={defaults.navigator === true}
        onCheckedChange={(navigator) => void change(host, { key: "navigator", value: navigator })}
      />
    </SettingsWell>
    <SettingsWell className={ROLE_WELL}>
      <SelectionRow
        host={host}
        defaults={defaults}
        setting="navigatorLead"
        title="A navigator's lead starts on"
        caption="For the new lead it watches; Automatic picks a different harness or model from the navigator's when one is ready"
        only={LEAD_HARNESSES}
      />
    </SettingsWell>
  </SettingsCard>
);

/** The Host whose settings show, when there is more than one to pick from. */
const WhichHost = ({
  hosts,
  host,
  onPick,
}: {
  readonly hosts: ReadonlyArray<HostView>;
  readonly host: HostView;
  readonly onPick: (hostKey: string) => void;
}) => (
  <SettingsWell outlined>
    <SettingsRow title="Host" caption="Each host keeps its own; a lead uses its host's">
      <HostPicker hosts={hosts} value={host.key} onChange={onPick} includeOffline />
    </SettingsRow>
  </SettingsWell>
);

const Notice = ({ children }: { readonly children: ReactNode }) => (
  <SettingsCard
    title="Workers start on"
    action={<OpenUsage />}
    data-testid="constellation-defaults"
  >
    <SettingsWell>
      <div
        role="status"
        className="px-panel text-caption text-text-subtle flex min-h-12 items-center gap-3 py-2"
      >
        {children}
      </div>
    </SettingsWell>
  </SettingsCard>
);

const HostCards = ({
  host,
  view,
}: {
  readonly host: HostView;
  readonly view: HostDefaultsView;
}) => {
  const cards = (defaults: HostDefaults) => (
    <>
      <WorkersStartOn host={host} defaults={defaults} />
      <Inspector host={host} defaults={defaults} />
      <Navigator host={host} defaults={defaults} />
    </>
  );

  return RefusableView.$match(view, {
    Loading: () => <Notice>Reading {host.label}…</Notice>,
    Empty: () => <Notice>Reading {host.label}…</Notice>,
    Ready: ({ value }) => cards(value),
    Failed: ({ error }) => (
      <Notice>
        <span className="min-w-0 flex-1">
          Couldn't read {host.label}'s settings: {error.message}
        </span>
        <SettingsButton onClick={() => void hostDefaults.read(host.key)}>Retry</SettingsButton>
      </Notice>
    ),
    Refused: ({ error }) => <Notice>{error.message}</Notice>,
    // The last values read stay on show, and can't change until the Host is back.
    Away: ({ last }) => (
      <>
        <Notice>
          {host.label} isn't connected
          {Option.isSome(last) ? "; these are the last settings read" : ""}
        </Notice>
        {Option.isSome(last) ? (
          <div inert className="gap-gap flex flex-col opacity-(--opacity-dimmed)">
            {cards(last.value)}
          </div>
        ) : null}
      </>
    ),
  });
};

/** Fits the host row's fact lane in a two-up card. */
const METER = 96;

/** One slot per worker the host runs at once, the working ones lit; wide caps get thinner slots. */
const SlotMeter = ({ cap }: { readonly cap: WorkerCap }) => {
  const slots = Math.max(1, cap.cap);
  const gap = slots > 24 ? 1 : slots > 8 ? 2 : 4;
  const width = Math.max(1, Math.floor((METER - gap * (slots - 1)) / slots));

  return (
    <svg
      aria-hidden
      width={METER}
      height={10}
      viewBox={`0 0 ${METER} 10`}
      className="pixelated block shrink-0"
      data-testid="worker-slots"
      data-working={cap.working}
      data-slots={slots}
    >
      {Array.from({ length: slots }, (_, i) => (
        <rect
          key={i}
          x={i * (width + gap)}
          width={width}
          height={10}
          style={{
            fill: i < cap.working ? "var(--color-text-strong)" : "light-dark(#0000000f, #ffffff12)",
          }}
        />
      ))}
    </svg>
  );
};

const COUNT = "text-text-subtle w-14 text-right font-mono text-[11px] leading-4 tabular";

/** A connected host's slots, read from its daemon; reports its cap up for the footer's totals. */
const HostSlots = ({
  host,
  onCap,
}: {
  readonly host: HostView;
  readonly onCap: (key: string, cap: WorkerCap | null) => void;
}) => {
  const { view } = useHostResources(host.key);
  const workers = workersFactOf(view);
  const cap = WorkersFact.$is("Slots")(workers) ? workers.cap : null;

  useEffect(() => {
    onCap(host.key, cap);
  }, [host.key, cap, onCap]);

  // A Host that leaves (disconnects) drops its slots from the totals.
  useEffect(() => () => onCap(host.key, null), [host.key, onCap]);

  const fact = WorkersFact.$match(workers, {
    Slots: ({ cap: slots }) => (
      <span className="flex items-center gap-3">
        <SlotMeter cap={slots} />
        {slots.waiting === 0 ? null : <span>{slots.waiting} waiting</span>}
      </span>
    ),
    Reading: () => "Reading…",
    Failed: ({ message }) => `Couldn't read workers: ${message}`,
    NoWorkers: () => "This daemon doesn't run workers",
    Away: () => null,
  });

  return (
    <SettingsHostRow
      name={host.label}
      colour={host.colour ?? "var(--color-text-faint)"}
      fact={fact}
      offline={WorkersFact.$is("Away")(workers)}
    >
      <span className={COUNT} data-testid="worker-count">
        {cap === null ? "" : `${cap.working} / ${cap.cap}`}
      </span>
    </SettingsHostRow>
  );
};

/** "5 working · 13 free · 1 waiting", over the hosts that answered. */
const capTotals = (caps: ReadonlyArray<WorkerCap>) => {
  const working = caps.reduce((n, c) => n + c.working, 0);
  const free = caps.reduce((n, c) => n + Math.max(0, c.cap - c.working), 0);
  const waiting = caps.reduce((n, c) => n + c.waiting, 0);

  return [
    `${working} working`,
    `${free} free`,
    ...(waiting === 0 ? [] : [`${waiting} waiting`]),
  ].join(" · ");
};

/** Display only: capacity is set per host in Hosts (DESIGN.md, SR-04). */
const WorkersAtOnce = () => {
  const hosts = useApp((s) => s.hosts);
  const { openSettings } = useShellActions();
  const [caps, setCaps] = useState<Readonly<Record<string, WorkerCap | null>>>({});

  const onCap = useCallback(
    (key: string, cap: WorkerCap | null) =>
      setCaps((prev) => (prev[key] === cap ? prev : { ...prev, [key]: cap })),
    []
  );

  // A Host away reports no cap (`workersFactOf`), so its slots leave the totals.
  const answered = hosts.flatMap((h) => {
    const cap = caps[h.key];

    return cap == null ? [] : [cap];
  });

  return (
    <SettingsCard
      title="Workers at once"
      aside="Set per host"
      status={answered.length === 0 ? undefined : capTotals(answered)}
      action={
        hasClientCapability("machines") ? (
          <SettingsButton onClick={() => openSettings("hosts")}>Hosts…</SettingsButton>
        ) : undefined
      }
      data-testid="workers-at-once"
    >
      <SettingsWell>
        {hosts.map((host) => (
          <HostSlots key={host.key} host={host} onCap={onCap} />
        ))}
      </SettingsWell>
    </SettingsCard>
  );
};

const PERMISSION: Readonly<Record<PermissionMode, string>> = {
  plan: "Plan",
  supervised: "Supervised",
  "auto-edits": "Auto edits",
  auto: "Auto",
  "full-access": "Full access",
};

const PermissionRow = ({
  harness,
  hostKey,
}: {
  readonly harness: string;
  readonly hostKey: string;
}) => {
  const modelHost = useModelHost(hostKey);

  const mode =
    useSessionDefault(harness, modelHost(harness))?.permissionMode ?? DEFAULT_PERMISSION_MODE;

  return (
    <div className="px-panel flex h-12 items-center gap-2.5">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-[2px]"
        style={{ backgroundColor: hueVar(harness) }}
      />
      <span className="text-body text-text-default min-w-0 flex-1 truncate">
        {harnessName(harness)} workers
      </span>
      <span className="text-caption text-text-subtle shrink-0">{PERMISSION[mode]}</span>
    </div>
  );
};

const Permissions = ({
  hostKey,
  view,
}: {
  readonly hostKey: string;
  readonly view: HostDefaultsView;
}) => {
  const { openSettings } = useShellActions();

  const harnesses = Option.match(shownDefaults(view), {
    onNone: () => [],
    onSome: (held) => {
      const roles = new Set([startsOn(held, "backend"), startsOn(held, "ui")]);

      return [...roles].flatMap((harness) => (harness === null ? [] : [harness]));
    },
  });

  return (
    <SettingsCard
      title="Permissions"
      aside="From Harnesses"
      action={<SettingsButton onClick={() => openSettings("harnesses")}>Harnesses…</SettingsButton>}
    >
      <SettingsWell>
        {harnesses.map((harness) => (
          <PermissionRow key={harness} harness={harness} hostKey={hostKey} />
        ))}
        <p className="px-panel text-caption text-text-subtle flex h-12 items-center">
          You can still change a worker after it starts
        </p>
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

export const ConstellationsPage = () => {
  const hosts = useApp((s) => s.hosts);
  const [picked, setPicked] = useState<string | null>(null);
  const host = hosts.find((h) => h.key === picked) ?? hosts.find(pickable) ?? hosts[0];
  const view = useHostDefaults(host);

  return (
    <SettingsPage
      title={sectionInfo("constellations").title}
      blurb="What a lead's workers start on when the lead doesn't say."
      scope="Each host"
      scopeIcon={<ScreenGlyph />}
    >
      {host === undefined || hosts.length < 2 ? null : (
        <WhichHost hosts={hosts} host={host} onPick={setPicked} />
      )}
      {host === undefined ? null : <HostCards host={host} view={view} />}
      <SettingsGrid>
        <WorkersAtOnce />
        {host === undefined ? null : <Permissions hostKey={host.key} view={view} />}
      </SettingsGrid>
    </SettingsPage>
  );
};
