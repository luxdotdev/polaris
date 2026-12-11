/**
 * The model picker (DESIGN.md, Harness picker and Menus and popovers; Paper X-F 01): the
 * Harness chip opens an instrument card with the Harness switch in its header, the Models,
 * effort as a full-width track, fast mode and the Plan Limits. Picks are staged while it is
 * open and sent once when it closes; Escape closes without sending.
 */
import type { CelestialBody, HarnessKind } from "@polaris/protocol";
import {
  harnessHue,
  HarnessPicker,
  InstrumentPopoverContent,
  Popover,
  PopoverTrigger,
} from "@polaris/ui";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useHost } from "../../session/hooks.ts";
import { gateModel } from "../granted.ts";
import { fetchModels, listingOf } from "../listings.ts";
import { useAvailability, useHarnessModels } from "../live.ts";
import {
  choose,
  effortFor,
  findModel,
  type ModelChoice,
  type ModelData,
  modelLabel,
  shortlist,
} from "../model/models.ts";
import type { AvailabilityCheck } from "../model/check.ts";
import { modelsViewOf } from "../model/listing.ts";
import { type HarnessOption, listedOptions } from "../model/options.ts";
import {
  isSend,
  type Staged,
  stagedOf,
  type StagingEvent,
  stagings,
  shownOf,
} from "../model/staging.ts";
import { chipBadge, filterModels, offersSecurity, refusal } from "../model/security.ts";
import { setModelFilter, useModelFilter } from "../securityFilter.ts";
import { AvailabilitySheet } from "./Availability.tsx";
import { HarnessSwitch } from "./HarnessSwitch.tsx";
import { AccessBadge, FastIcon, ModelsWell, SettingsWell } from "./ModelCard.tsx";

export interface HarnessChipProps {
  readonly hostKey: string;
  readonly harness: HarnessKind;
  readonly model: string | null;
  readonly effort: string | null;
  readonly serviceTier?: "default" | "priority" | null;
  readonly fastAvailable?: boolean | undefined;
  readonly working?: boolean;
  /** The session's Celestial; unset on a new session, which shows the Harness tile. */
  readonly celestial?: CelestialBody | undefined;
  readonly disabled?: boolean;
  /** Picking a Model: `SetModel`, a Fork on it, or the new session's choice. */
  readonly onModel: (choice: ModelChoice) => void;
  /** A line under "Model" saying how a pick takes effect ("Forks a new session"). */
  readonly modelNote?: string | undefined;
  /** Models can't change now (a Turn in flight); the reason replaces the list. */
  readonly modelBlocked?: string | undefined;
  /** Other Harnesses: what picking one does, and its label ("Fork on Codex"). */
  readonly harnesses?: {
    readonly onPick: (option: HarnessOption) => void;
    readonly verb: (option: HarnessOption) => string;
  };
  /** Controls the card, so `/model` in the composer can open it; uncontrolled when unset. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/** Whether the card's picks differ from what the session has. */
const changed = (next: Required<Staged>, current: Required<Staged>) =>
  next.model !== current.model ||
  next.effort !== current.effort ||
  next.serviceTier !== current.serviceTier;

const chipLabel = (name: string, label: string, cvp: boolean, fast: boolean) =>
  [name, label, cvp ? "CVP: Defense Access" : null, fast ? "fast mode on" : null]
    .filter((p) => p !== null)
    .join(", ");

const footerStatus = (name: string, version: string | null, host: string | undefined) =>
  [version === null ? name : `${name} ${version}`, host].filter((p) => p !== undefined).join(" · ");

export const HarnessChip = (props: HarnessChipProps) => {
  const { hostKey, harness, model, effort, working = false, disabled = false, harnesses } = props;
  const [ownOpen, setOwnOpen] = useState(false);
  const open = props.open ?? ownOpen;
  const setOpen = props.onOpenChange ?? setOwnOpen;
  const [sheet, setSheet] = useState(false);
  const card = useId();
  const staging = useSyncExternalStore(stagings.subscribe, () => stagings.get(card));
  const content = useRef<HTMLDivElement>(null);
  // Every reader keeps the last good list through a failed refresh (06-11).
  const models = useHarnessModels(hostKey, harness);
  const { options } = useAvailability(hostKey);
  const host = useHost(hostKey);
  const name = harnessHue(harness).name;
  const filterable = offersSecurity(models.models);
  const remembered = useModelFilter();
  const filter = filterable ? remembered : "all";
  const { top, more } = shortlist(harness, filterModels(filter, models.models));
  const current = { model, effort, serviceTier: props.serviceTier ?? null };
  const shown = shownOf(stagedOf(staging), current);
  const { model: shownModel, effort: shownEffort, serviceTier: shownTier } = shown;
  const selected = findModel(models.models, shownModel);
  // A Model the account can't run is never sent: its row can't be picked, nor its effort or tier.
  const listing = listingOf(models);
  const settable = props.modelBlocked === undefined && refusal(listing, shownModel) === null;
  const version = options.find((o) => o.kind === harness)?.version ?? null;
  const cvp = chipBadge(findModel(models.models, model), models.access);
  const fast = harness === "codex" && props.serviceTier === "priority";

  // Each opening asks again for a listing that failed; an answered one is read from the cache.
  useEffect(() => {
    if (open) void fetchModels(hostKey, harness, false);
  }, [open, hostKey, harness]);

  // One send per opening or Harness switch: the picks over the session's own, if they differ.
  const commit = (staged: Staged) => {
    // A Turn that started while the card was open blocks Model changes: the picks go nowhere.
    if (props.modelBlocked !== undefined) return;
    const next = shownOf(staged, current);
    const picked = models.models.find((m) => m.id === next.model);

    if (!changed(next, current)) return;
    gateModel(
      listing,
      "Couldn't switch",
      props.onModel
    )({
      ...(picked === undefined
        ? { model: next.model, effort: next.effort }
        : choose(picked, next.effort)),
      serviceTier: next.serviceTier,
    });
  };

  const step = (event: StagingEvent) => {
    for (const emitted of stagings.step(card, event).emitted.filter(isSend)) commit(emitted.staged);
  };

  const latest = useRef(step);

  useLayoutEffect(() => {
    latest.current = step;
  });

  // An Escape marks the close Radix asks for next as one that drops the picks; if the card stays
  // open through it, a later pick or another close clears the mark.
  const escaping = useRef(false);
  const dropping = useRef(false);

  // The card follows `open` however it changes: Radix, the parent, or `/model`.
  useEffect(() => {
    const closing = dropping.current ? { type: "escape" as const } : { type: "close" as const };

    dropping.current = false;
    latest.current(open ? { type: "open", harness } : closing);
  }, [open, harness]);

  useEffect(() => () => stagings.forget(card), [card]);

  const onOpenChange = (next: boolean) => {
    dropping.current = !next && escaping.current;
    escaping.current = false;
    setOpen(next);
  };

  // A refused row can't be clicked, and commit() checks access again before sending. Its effort
  // is the session's at the close, fitted to the Model there.
  const stage = (patch: Staged) => {
    dropping.current = false;
    step({ type: "stage", patch });
  };

  const stageModel = (m: ModelData) => stage({ model: m.id });

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild disabled={disabled}>
          <HarnessPicker
            harness={harness}
            model={modelLabel(models.models, model, effort)}
            aria-label={chipLabel(
              name,
              modelLabel(models.models, model, effort),
              cvp !== null,
              fast
            )}
            suffix={
              cvp === null && !fast ? undefined : (
                <>
                  {cvp === null ? null : <AccessBadge>{cvp}</AccessBadge>}
                  {fast ? <FastIcon /> : null}
                </>
              )
            }
            working={working}
            celestial={props.celestial}
            data-testid="model-picker"
          />
        </PopoverTrigger>
        <InstrumentPopoverContent
          align="start"
          ref={content}
          className="w-[360px]"
          data-testid="model-card"
          onEscapeKeyDown={() => {
            escaping.current = true;
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            content.current
              ?.querySelector<HTMLElement>(
                "[data-selected], [role=radio]:not([aria-disabled]), [data-row]"
              )
              ?.focus();
          }}
          header={{
            title: "Model",
            control:
              harnesses === undefined ? undefined : (
                <HarnessSwitch
                  hostKey={hostKey}
                  current={harness}
                  options={listedOptions(options)}
                  onPick={(option) => {
                    step({ type: "switch" });
                    harnesses.onPick(option);
                  }}
                  verb={harnesses.verb}
                />
              ),
          }}
          wells={[
            <ModelsWell
              key="models"
              top={top}
              more={more}
              shown={selected?.id ?? shownModel}
              access={models.access}
              filter={filterable ? { value: filter, onChange: setModelFilter } : undefined}
              note={props.modelNote}
              view={modelsViewOf({ blocked: props.modelBlocked, entry: models.entry })}
              onPick={stageModel}
              onRefresh={models.refresh}
              onOtherHarnesses={() => {
                onOpenChange(false);
                setSheet(true);
              }}
            />,
            <SettingsWell
              key="settings"
              hostKey={hostKey}
              harness={harness}
              model={settable ? selected : undefined}
              effort={selected === undefined ? shownEffort : effortFor(selected, shownEffort)}
              fastAvailable={props.fastAvailable === true && settable}
              fast={shownTier === "priority"}
              onEffort={(next) => stage({ effort: next })}
              onFast={(on) => stage({ serviceTier: on ? "priority" : "default" })}
              onSend={() => onOpenChange(false)}
            />,
          ]}
          footer={{ status: footerStatus(name, version, host?.label) }}
        />
      </Popover>
      <AvailabilitySheet hostKey={hostKey} open={sheet} onOpenChange={setSheet} />
    </>
  );
};

const NO_HARNESS: Readonly<Record<AvailabilityCheck["_tag"], string>> = {
  Checking: "Checking harnesses…",
  Reported: "No harness ready",
  CannotCheck: "Can't check harnesses",
};

/** The chip before a Harness is chosen: while the Host is checked, none is ready, or it can't say. */
export const NoHarnessChip = ({ check }: { readonly check: AvailabilityCheck }) => (
  <span
    className="rounded-control bg-fill-selected text-caption text-text-subtle inline-flex h-[26px] shrink-0 items-center px-2"
    data-testid="model-picker"
  >
    {NO_HARNESS[check._tag]}
  </span>
);
