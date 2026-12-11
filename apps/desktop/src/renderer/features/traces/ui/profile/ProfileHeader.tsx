/**
 * The open Profile's header (DESIGN.md, Traces → Profile; Paper P1–P3): `PROFILE`, its process,
 * what it recorded (and the stretch of the open trace it overlaps), the selected frame's file:line,
 * "Add to agent session ⌘L", then maximize or restore, "Back to trace" and close. In the main area
 * it is the trace bar's card; docked, a 44px row.
 */
import type { Profile, ProfileFunction, TraceDetail } from "@polaris/protocol";
import { CloseIcon, cn, IconButton } from "@polaris/ui";
import { Match } from "effect";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { commandShortcut } from "../../../../../shared/keymap.ts";
import { menuShortcut } from "../../../../shell/menu/index.ts";
import { formatDuration } from "../../model/format.ts";
import {
  opensInEditor,
  originLabel,
  placeLabel,
  processLabel,
} from "../../model/profile/labels.ts";
import { openTraceNs } from "../../model/profile/openTrace.ts";
import { overlap, rangeLabel } from "../../model/profile/overlap.ts";
import { KICKER, Pill } from "../span/parts.tsx";
import type { ProfilePlace } from "./placement.ts";

const recordedOf = (profile: Profile) =>
  Match.value(profile.status).pipe(
    Match.when("failed", () => "recording failed"),
    Match.when("recording", () => "recording"),
    Match.when("completed", () => `${formatDuration(profile.durationMs)} recorded`),
    Match.exhaustive
  );

/** The open trace's stretch the Profile recorded; null with no trace or no overlap. */
const sharedOf = (profile: Profile, trace: TraceDetail | null) => {
  if (trace === null) return null;
  const { startNs, endNs } = openTraceNs(trace);

  return overlap(profile, startNs, endNs);
};

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "60–700 ms of this trace · 12 s recorded", or what it recorded and how when it owns the area. */
const facts = (profile: Profile, trace: TraceDetail | null, place: ProfilePlace): ReactNode => {
  const recorded = recordedOf(profile);
  const shared = sharedOf(profile, trace);

  if (shared === null)
    return place === "main" && profile.status === "completed"
      ? `${recorded} · ${lowerFirst(originLabel(profile))}`
      : recorded;

  return (
    <>
      <span className="text-text-strong" data-testid="profile-range">
        {rangeLabel(shared.stretch)}
      </span>
      {` of this trace · ${recorded}`}
    </>
  );
};

/** Arrows out: give the docked Profile the main area. Arrows in: give it back. */
const SizeIcon = ({ out }: { readonly out: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden className="text-text-subtle">
    <path
      d={
        out
          ? "M8.5 2.5 H11.5 V5.5 M5.5 11.5 H2.5 V8.5 M11.5 2.5 L8 6 M2.5 11.5 L6 8"
          : "M11 6 H8 V3 M3 8 H6 V11 M8 6 L11.5 2.5 M6 8 L2.5 11.5"
      }
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

export interface HeaderProps {
  readonly profile: Profile;
  readonly trace: TraceDetail | null;
  readonly place: ProfilePlace;
  readonly maximized: boolean;
  readonly frameFn: ProfileFunction | null;
  readonly checkout: string | null;
  readonly onOpen: (fn: ProfileFunction) => void;
  readonly onAdd: (() => void) | null;
  readonly onMaximize: (maximized: boolean) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
}

const FramePill = ({
  frameFn,
  checkout,
  onOpen,
}: Pick<HeaderProps, "frameFn" | "checkout" | "onOpen">) =>
  frameFn === null ? null : opensInEditor(frameFn, checkout) ? (
    <Pill
      mono
      onClick={() => onOpen(frameFn)}
      hint={menuShortcut("view.edit")}
      title={`Open ${placeLabel(frameFn, checkout)} in the editor`}
      testId="profile-open-frame"
    >
      {`${frameFn.name} · ${placeLabel(frameFn, checkout)}`}
    </Pill>
  ) : (
    <span
      className="text-code-inline text-text-subtle shrink-0 font-mono"
      data-testid="profile-frame"
    >
      {`${frameFn.name} ${placeLabel(frameFn, checkout)}`}
    </span>
  );

/** Set when the size toggle had focus as it moved the panel; the toggle in its new place takes it. */
let refocusSize = false;

/** Maximize or Dock, with focus on the counterpart toggle whether or not the header remounts. */
const SizeToggle = ({ maximized, onMaximize }: Pick<HeaderProps, "maximized" | "onMaximize">) => {
  const slot = useRef<HTMLSpanElement>(null);

  // Runs on the size change itself, so a set flag never waits for the next Profile's mount.
  useLayoutEffect(() => {
    if (!refocusSize) return;
    refocusSize = false;
    slot.current?.querySelector("button")?.focus();
  }, [maximized]);

  return (
    <span ref={slot} className="contents">
      <IconButton
        size="sm"
        label={maximized ? "Dock the profile under the trace" : "Maximize the profile"}
        icon={<SizeIcon out={!maximized} />}
        onClick={(event) => {
          refocusSize = event.currentTarget === document.activeElement;
          onMaximize(!maximized);
        }}
      />
    </span>
  );
};

export const ProfileHeader = (props: HeaderProps) => {
  const { profile, trace, place, maximized, onAdd, onMaximize, onBack, onClose } = props;
  const main = place === "main";
  const shares = sharedOf(profile, trace) !== null;

  return (
    <div
      className={cn(
        "flex shrink-0 items-center",
        main
          ? "bg-well ring-hairline rounded-row mx-2 mt-2 h-[34px] gap-2.5 pr-2 pl-3 ring-1 ring-inset"
          : "px-panel h-11 gap-3"
      )}
      data-testid="profile-header"
      data-place={place}
    >
      <span className={`${KICKER} text-text-subtle shrink-0 font-medium`}>Profile</span>
      {main ? <span className="bg-hairline h-3.5 w-px shrink-0" /> : null}
      <span
        className="text-label text-text-strong max-w-[240px] shrink-0 truncate font-mono font-medium"
        title={`${profile.command} · pid ${profile.pid}`}
      >
        {main ? processLabel(profile) : (profile.service ?? profile.command)}
      </span>
      <span className="text-caption text-text-subtle min-w-0 flex-1 truncate font-mono">
        {facts(profile, trace, place)}
      </span>
      {main && trace !== null && !shares ? (
        <Pill onClick={onBack} hint={trace.summary.root} testId="profile-back-to-trace">
          Back to trace
        </Pill>
      ) : null}
      <FramePill {...props} />
      {onAdd === null ? null : (
        <Pill
          onClick={onAdd}
          hint={commandShortcut("traces.addToSession")}
          testId="profile-add-to-session"
        >
          Add to agent session
        </Pill>
      )}
      {shares ? <SizeToggle maximized={maximized} onMaximize={onMaximize} /> : null}
      <IconButton
        size="sm"
        label="Close profile"
        icon={<CloseIcon size={14} />}
        onClick={onClose}
      />
    </div>
  );
};
