/**
 * Settings → Views (DESIGN.md, Views and View Presets; Paper "Polaris — View Presets", VP1–VP4):
 * a View Preset fills in the title bar's views once; editing any view makes them Custom.
 * Views are a Client Setting; hiding one never takes its tools from agents.
 */
import {
  CheckIcon,
  cn,
  Kbd,
  Kicker,
  LockIcon,
  SettingsButton,
  SettingsCard,
  SettingsPage,
  SettingsSwitch,
  SettingsWell,
  showToast,
  PixelFailedIcon,
} from "@polaris/ui";
import { createElement } from "react";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import { currentKeyPlatform } from "../../../../shared/chord.ts";
import {
  ALWAYS_SHOWN,
  applyPreset,
  isCustom,
  PRESET_IDS,
  toggleView,
  VIEW_IDS,
  VIEW_PRESETS,
  visibleViews,
  type ViewId,
  type ViewPresetId,
  type ViewsSetting,
} from "../../../../shared/views.ts";
import { sectionInfo } from "../model/sections.ts";
import {
  customCaption,
  desktopOnlyViewsNote,
  offeredViews,
  PRESET_NAMES,
  presetCaption,
  VIEW_COPY,
  viewShortcuts,
} from "../model/views.ts";
import { saveViews, useSettings } from "../store.ts";

const ScreenGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <rect x="1.5" y="2" width="9" height="6.5" rx="1" fill="none" stroke="currentColor" />
    <path d="M4 10.5h4" stroke="currentColor" strokeLinecap="round" />
  </svg>
);

const save = (views: ViewsSetting) =>
  void saveViews(views).then((error) => {
    if (error !== null)
      showToast({
        source: "starlight",
        icon: createElement(PixelFailedIcon, { size: 16 }),
        title: "Couldn't save views",
        message: error,
      });
  });

/** An abstract mode switch: one segment per view, the first as selected. */
const MiniSwitch = ({ count }: { readonly count: number }) => (
  <span aria-hidden className="bg-well flex items-center gap-[3px] rounded-full p-[3px]">
    {Array.from({ length: count }, (_, i) => (
      <span
        key={i}
        className={cn(
          "h-1.5 rounded-full",
          i === 0 ? "bg-text-strong/80 w-5" : "bg-text-subtle/40 w-3.5"
        )}
      />
    ))}
  </span>
);

/** A radio's mark, as on Appearance's theme cards. */
const RadioMark = ({ selected }: { readonly selected: boolean }) =>
  selected ? (
    <span className="bg-text-strong text-panel grid size-5 shrink-0 place-items-center rounded-full">
      <CheckIcon size={12} />
    </span>
  ) : (
    <span className="border-text-subtle/60 size-5 shrink-0 rounded-full border" />
  );

const TILE = "rounded-card bg-panel flex min-w-0 flex-col overflow-clip border text-left";

const tileBorder = (selected: boolean) =>
  selected
    ? "border-text-strong/60 shadow-[0_0_0_3px_light-dark(#0000000a,#ffffff0f)]"
    : "border-hairline hover:border-text-strong/20";

interface TileProps {
  readonly name: string;
  readonly caption: string;
  readonly count: number;
  readonly selected: boolean;
  readonly kicker?: string;
  /** False for Custom until a view is edited: a dashed tile with no radio. */
  readonly radio?: boolean;
}

const TileBody = ({ name, caption, count, selected, kicker, radio = true }: TileProps) => (
  <>
    <span className="border-hairline grid h-16 place-items-center border-b">
      <MiniSwitch count={count} />
    </span>
    <span className="flex items-start gap-2 px-3 py-2.5">
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-label text-text-strong whitespace-nowrap">{name}</span>
          {kicker === undefined ? null : <Kicker>{kicker}</Kicker>}
        </span>
        <span className="text-caption text-text-subtle">{caption}</span>
      </span>
      {radio ? <RadioMark selected={selected} /> : null}
    </span>
  </>
);

/** Minimal, Full-stack, Security and All-in, then Custom once a view has been changed. */
const PresetTiles = ({ views }: { readonly views: ViewsSetting }) => {
  const custom = isCustom(views);

  return (
    <div
      role="radiogroup"
      aria-label="View preset"
      className="px-gap grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2"
    >
      {PRESET_IDS.map((preset: ViewPresetId) => {
        const selected = !custom && views.preset === preset;

        return (
          <button
            key={preset}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={PRESET_NAMES[preset]}
            onClick={() => save(applyPreset(preset))}
            className={cn(TILE, "cursor-default", tileBorder(selected))}
          >
            <TileBody
              name={PRESET_NAMES[preset]}
              caption={presetCaption(preset)}
              count={offeredViews(VIEW_PRESETS[preset]).length}
              selected={selected}
              {...(preset === "full-stack" ? { kicker: "Default" } : {})}
            />
          </button>
        );
      })}
      {/* Custom isn't chosen here: changing a view below selects it. */}
      <div
        role="radio"
        aria-checked={custom}
        aria-disabled={!custom}
        aria-label="Custom"
        className={cn(TILE, custom ? tileBorder(true) : "border-text-subtle/40 border-dashed")}
      >
        <TileBody
          name="Custom"
          caption={customCaption(views)}
          count={offeredViews(visibleViews(views)).length}
          selected={custom}
          radio={custom}
        />
      </div>
    </div>
  );
};

/** A view's ⌘n by its place in the switch, or a dash while it is hidden. */
const ShortcutLane = ({ shortcut }: { readonly shortcut: string }) => (
  <span className="flex w-9 shrink-0 justify-center">
    {shortcut === "" ? (
      <span className="text-text-faint" aria-label="No shortcut">
        —
      </span>
    ) : (
      <Kbd>{shortcut}</Kbd>
    )}
  </span>
);

interface ViewRowProps {
  readonly id: ViewId;
  readonly views: ViewsSetting;
  readonly shortcut: string;
}

const ViewRow = ({ id, views, shortcut }: ViewRowProps) => {
  const copy = VIEW_COPY[id];
  const locked = id === ALWAYS_SHOWN;
  const shown = visibleViews(views).includes(id);
  const control = `view-${id}`;

  return (
    <div className="flex items-center gap-3 px-[var(--spacing-panel)] py-[calc(var(--spacing-gap)+2px)]">
      <ShortcutLane shortcut={shortcut} />
      <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", !shown && "opacity-60")}>
        <label htmlFor={control} className="text-body text-text-default truncate">
          {copy.name}
        </label>
        <span className="text-caption text-text-subtle truncate">
          {locked ? `${copy.caption} · always shown` : copy.caption}
        </span>
      </div>
      {locked ? <LockIcon size={12} className="text-text-faint" aria-hidden /> : null}
      <SettingsSwitch
        id={control}
        checked={shown}
        disabled={locked}
        onCheckedChange={(on) => save(toggleView(views, id, on))}
      />
    </div>
  );
};

export const ViewsPage = () => {
  const views = useSettings((s) => s.views);
  const keybindings = useSettings((s) => s.keybindings);
  const shortcuts = viewShortcuts(views, keybindings, currentKeyPlatform());
  const info = sectionInfo("views");
  const available = offeredViews(VIEW_IDS);
  const elsewhere = desktopOnlyViewsNote();
  const shown = visibleViews(views).filter((id) => available.includes(id)).length;

  return (
    <SettingsPage
      title={info.title}
      blurb={info.blurb}
      scope={clientCopy().localHost}
      scopeIcon={<ScreenGlyph />}
    >
      <SettingsCard title="Preset" aside="Fills in the views below once">
        <PresetTiles views={views} />
      </SettingsCard>
      <SettingsCard
        title="Views"
        aside={`${shown} of ${available.length} in the title bar`}
        status={
          elsewhere === null
            ? "Hidden views stay available to agents"
            : `Hidden views stay available to agents. ${elsewhere}`
        }
        action={
          isCustom(views) ? (
            <SettingsButton onClick={() => save(applyPreset(views.preset))}>
              {`Reset to ${PRESET_NAMES[views.preset]}`}
            </SettingsButton>
          ) : undefined
        }
      >
        <SettingsWell>
          {available.map((id) => (
            <ViewRow key={id} id={id} views={views} shortcut={shortcuts[id]} />
          ))}
        </SettingsWell>
      </SettingsCard>
    </SettingsPage>
  );
};
