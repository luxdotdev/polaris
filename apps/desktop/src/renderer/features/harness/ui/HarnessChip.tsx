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
import { useEffect, useRef, useState } from "react";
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
import { modelsViewOf } from "../model/listing.ts";
import { type HarnessOption, listedOptions } from "../model/options.ts";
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

/** What the open card has picked but not sent yet: committed on close, dropped on Escape. */
interface Staged {
  readonly model: string | null;
  readonly effort: string | null;
  readonly serviceTier?: "default" | "priority" | null;
}

/** Whether the open card staged anything the session doesn't already have. */
const changed = (staged: Staged, current: Staged) =>
  staged.model !== current.model ||
  staged.effort !== current.effort ||
  (staged.serviceTier ?? null) !== (current.serviceTier ?? null);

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
  const [staged, setStaged] = useState<Staged | null>(null);
  const cancelled = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const models = useHarnessModels(hostKey, harness);
  const { options } = useAvailability(hostKey);
  const host = useHost(hostKey);
  const name = harnessHue(harness).name;
  const filterable = offersSecurity(models.models);
  const remembered = useModelFilter();
  const filter = filterable ? remembered : "all";
  const { top, more } = shortlist(harness, filterModels(filter, models.models));
  const shownModel = staged?.model ?? model;
  const shownEffort = staged === null ? effort : staged.effort;
  const shownTier = staged === null ? props.serviceTier : staged.serviceTier;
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

  // One send per opening: what was staged, if it differs from what the session has.
  const commit = () => {
    const picked = models.models.find((m) => m.id === staged?.model);

    if (
      staged !== null &&
      changed(staged, { model, effort, serviceTier: props.serviceTier ?? null })
    )
      gateModel(
        listing,
        "Couldn't switch",
        props.onModel
      )({
        ...(picked === undefined
          ? { model: staged.model, effort: staged.effort }
          : choose(picked, staged.effort)),
        serviceTier: staged.serviceTier ?? null,
      });
  };

  const onOpenChange = (next: boolean) => {
    if (!next && !cancelled.current) commit();
    setStaged(null);
    cancelled.current = false;
    setOpen(next);
  };

  // A refused row can't be clicked, and commit() checks access again before sending.
  const stageModel = (m: ModelData) =>
    setStaged({ model: m.id, effort: effortFor(m, shownEffort), serviceTier: shownTier ?? null });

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
            cancelled.current = true;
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
                  onPick={harnesses.onPick}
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
              effort={shownEffort}
              fastAvailable={props.fastAvailable === true && settable}
              fast={shownTier === "priority"}
              onEffort={(next) =>
                setStaged({ model: shownModel, effort: next, serviceTier: shownTier ?? null })
              }
              onFast={(on) =>
                setStaged({
                  model: shownModel,
                  effort: shownEffort,
                  serviceTier: on ? "priority" : "default",
                })
              }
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

/** The chip before a Harness is chosen: while the Host is checked, or when none is ready. */
export const NoHarnessChip = ({ loading }: { readonly loading: boolean }) => (
  <span
    className="rounded-control bg-fill-selected text-caption text-text-subtle inline-flex h-[26px] shrink-0 items-center px-2"
    data-testid="model-picker"
  >
    {loading ? "Checking harnesses…" : "No harness ready"}
  </span>
);
