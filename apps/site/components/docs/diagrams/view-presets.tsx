"use client";

/**
 * Settings → Views in small: choose a preset or switch views, and the title bar and its ⌘
 * numbers follow, as `apps/desktop/src/shared/views.ts` computes them.
 */
import { Button, CheckIcon, cn, Kbd, Kicker, LockIcon, Switch } from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";

const VIEWS = [
  "orchestrate",
  "review",
  "edit",
  "data",
  "traces",
  "requests",
  "vulnerabilities",
  "exposure",
] as const;

type View = (typeof VIEWS)[number];

type Preset = "minimal" | "full-stack" | "security" | "all-in";

const PRESETS: Readonly<
  Record<Preset, { readonly name: string; readonly views: readonly View[] }>
> = {
  minimal: { name: "Minimal", views: ["orchestrate", "edit"] },
  "full-stack": {
    name: "Full-stack",
    views: ["orchestrate", "review", "edit", "data", "traces", "requests"],
  },
  security: {
    name: "Security",
    views: ["orchestrate", "review", "edit", "vulnerabilities", "exposure"],
  },
  "all-in": { name: "All-in", views: VIEWS },
};

const PRESET_IDS: readonly Preset[] = ["minimal", "full-stack", "security", "all-in"];

/** The title bar's label, and the name Settings gives it. */
const COPY: Readonly<Record<View, { readonly label: string; readonly name: string }>> = {
  orchestrate: { label: "Orchestrate", name: "Orchestrator" },
  review: { label: "Review", name: "Review" },
  edit: { label: "Edit", name: "Editor" },
  data: { label: "Data", name: "Data" },
  traces: { label: "Traces", name: "Traces" },
  requests: { label: "Requests", name: "Requests" },
  vulnerabilities: { label: "Vulnerabilities", name: "Vulnerabilities" },
  exposure: { label: "Exposure", name: "Exposure" },
};

type Setting = { readonly preset: Preset; readonly visible: readonly View[] };

const shownOf = (s: Setting) => VIEWS.filter((v) => v === "orchestrate" || s.visible.includes(v));

const isCustom = (s: Setting) => {
  const shown = shownOf(s);
  const origin = PRESETS[s.preset].views;

  return shown.length !== origin.length || shown.some((v) => !origin.includes(v));
};

const spoken = (items: readonly string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** "From Security, plus Traces", as the Custom tile says it. */
const customCaption = (s: Setting) => {
  if (!isCustom(s)) return "Change any view below";
  const origin = PRESETS[s.preset].views;
  const shown = shownOf(s);
  const added = shown.filter((v) => !origin.includes(v)).map((v) => COPY[v].name);
  const removed = origin.filter((v) => !shown.includes(v)).map((v) => COPY[v].name);
  const parts = [`From ${PRESETS[s.preset].name}`];

  if (added.length > 0) parts.push(`plus ${spoken(added)}`);

  if (removed.length > 0) parts.push(`without ${spoken(removed)}`);

  return parts.join(", ");
};

const SEGMENT = "flex h-[30px] items-center gap-2 rounded-full px-3.5 text-label whitespace-nowrap";

/** The mode switch: the shown views with their ⌘n, then a visited hidden view, dashed. */
function TitleBar({
  shown,
  visiting,
}: {
  readonly shown: readonly View[];
  readonly visiting: View | null;
}) {
  return (
    <WellBody>
      <Kicker>Title bar</Kicker>
      <ol
        aria-label="Views in the title bar"
        className="bg-panel flex flex-wrap gap-1 rounded-[20px] p-1"
      >
        {shown.map((view, i) => (
          <li
            key={view}
            className={cn(
              SEGMENT,
              visiting === null && i === 0
                ? "bg-fill-selected text-text-strong"
                : "text-text-default"
            )}
          >
            {COPY[view].label}
            <Kbd variant="plain">{`⌘${i + 1}`}</Kbd>
          </li>
        ))}
        {visiting === null ? null : (
          <li
            className={cn(
              SEGMENT,
              "bg-fill-selected text-text-strong border-text-subtle border border-dashed"
            )}
          >
            {COPY[visiting].label}
            <span className="sr-only">, visited, no shortcut</span>
          </li>
        )}
      </ol>
    </WellBody>
  );
}

function Tile({
  name,
  caption,
  selected,
  kicker,
  dashed = false,
  onPick,
}: {
  readonly name: string;
  readonly caption: string;
  readonly selected: boolean;
  readonly kicker?: string;
  readonly dashed?: boolean;
  readonly onPick?: () => void;
}) {
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-label text-text-strong">{name}</span>
          {kicker === undefined ? null : <Kicker>{kicker}</Kicker>}
        </span>
        <span className="text-caption text-text-subtle">{caption}</span>
      </span>
      {selected ? (
        <span className="bg-text-strong text-panel grid size-5 shrink-0 place-items-center rounded-full">
          <CheckIcon size={12} />
        </span>
      ) : dashed ? null : (
        <span className="border-text-subtle/60 size-5 shrink-0 rounded-full border" />
      )}
    </>
  );

  const frame = cn(
    "bg-panel flex items-start gap-2 rounded-[10px] border px-3 py-2.5 text-left",
    selected
      ? "border-text-strong/60"
      : dashed
        ? "border-text-subtle/40 border-dashed"
        : "border-hairline hover:border-text-strong/20"
  );

  return onPick === undefined ? (
    <div role="radio" aria-checked={selected} aria-disabled={!selected} className={frame}>
      {body}
    </div>
  ) : (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onPick}
      className={cn(
        frame,
        "focus-visible:outline-starlight cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2"
      )}
    >
      {body}
    </button>
  );
}

function Presets({
  setting,
  choose,
}: {
  readonly setting: Setting;
  readonly choose: (p: Preset) => void;
}) {
  const custom = isCustom(setting);

  return (
    <div
      role="radiogroup"
      aria-label="View preset"
      className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2"
    >
      {PRESET_IDS.map((p) => (
        <Tile
          key={p}
          name={PRESETS[p].name}
          caption={
            p === "all-in" ? "Every view" : PRESETS[p].views.map((v) => COPY[v].name).join(", ")
          }
          selected={!custom && setting.preset === p}
          {...(p === "full-stack" ? { kicker: "Default" } : {})}
          onPick={() => choose(p)}
        />
      ))}
      <Tile name="Custom" caption={customCaption(setting)} selected={custom} dashed={!custom} />
    </div>
  );
}

function ViewRows({
  setting,
  toggle,
}: {
  readonly setting: Setting;
  readonly toggle: (view: View, on: boolean) => void;
}) {
  const shown = shownOf(setting);

  return (
    <ul className="flex flex-col">
      {VIEWS.map((view) => {
        const at = shown.indexOf(view);
        const locked = view === "orchestrate";
        const id = `view-preset-${view}`;

        return (
          <li key={view} className="flex min-h-10 items-center gap-3 py-1">
            <span className="flex w-9 shrink-0 justify-center">
              {at === -1 ? (
                <span className="text-text-faint" aria-label="No shortcut">
                  —
                </span>
              ) : (
                <Kbd>{`⌘${at + 1}`}</Kbd>
              )}
            </span>
            <label
              htmlFor={id}
              className={cn(
                "text-body text-text-default min-w-0 flex-1",
                at === -1 && "opacity-60"
              )}
            >
              {COPY[view].name}
              {locked ? (
                <span className="text-caption text-text-subtle"> · always shown</span>
              ) : null}
            </label>
            {locked ? <LockIcon size={12} className="text-text-faint" aria-hidden /> : null}
            <Switch
              id={id}
              checked={at !== -1}
              disabled={locked}
              onCheckedChange={(on) => toggle(view, on)}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Choose a preset or switch views; the title bar and its ⌘ numbers recompute. */
export function ViewPresets() {
  const [setting, setSetting] = useState<Setting>({
    preset: "full-stack",
    visible: PRESETS["full-stack"].views,
  });

  const [visiting, setVisiting] = useState<View | null>(null);
  const shown = shownOf(setting);
  const hidden = VIEWS.filter((v) => !shown.includes(v));
  const link = hidden[0] ?? null;

  const choose = (preset: Preset) => {
    setSetting({ preset, visible: PRESETS[preset].views });
    setVisiting(null);
  };

  const toggle = (view: View, on: boolean) => {
    const rest = shown.filter((v) => v !== view);

    setSetting({
      preset: setting.preset,
      visible: VIEWS.filter((v) => (v === view ? on : rest.includes(v))),
    });
    setVisiting(null);
  };

  return (
    <InstrumentFigure
      label="Settings → Views: a preset fills in the title bar, and ⌘ numbers follow each view's position"
      header={{ title: "Views", state: `${shown.length} of ${VIEWS.length} in the title bar` }}
      wells={[
        <div key="bar" aria-live="polite">
          <TitleBar shown={shown} visiting={visiting} />
        </div>,
        <WellBody key="settings">
          <Kicker>Preset</Kicker>
          <Presets setting={setting} choose={choose} />
          <Kicker className="pt-2">Views</Kicker>
          <ViewRows setting={setting} toggle={toggle} />
        </WellBody>,
      ]}
      footer={{
        status: "Agents keep every tool",
        action:
          visiting !== null ? (
            <Button size="sm" variant="ghost" onClick={() => setVisiting(null)}>
              Leave {COPY[visiting].label}
            </Button>
          ) : link === null ? undefined : (
            <Button size="sm" variant="ghost" onClick={() => setVisiting(link)}>
              Open {COPY[link].label}
            </Button>
          ),
      }}
    />
  );
}
