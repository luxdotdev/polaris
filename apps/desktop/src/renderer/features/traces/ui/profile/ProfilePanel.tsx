/**
 * The open Profile (DESIGN.md, Traces → Profile, "Profile layout and scrubber"; Paper P1–P3): it
 * owns the main area when no open trace overlaps it, else docks under the waterfall and span
 * panel. Header, range row with the legend, minimap scrubber, then the flame chart beside hot
 * functions; or the recording, reading or failed state in their place.
 */
import { type ProfileDetail, type ProfileFunction, WorkspaceId } from "@polaris/protocol";
import { cn } from "@polaris/ui";
import { useCallback, useEffect, useMemo } from "react";
import { useApp, useCommands } from "../../../../shell/hooks.ts";
import { useOpenInEditor } from "../../../editor-links/index.ts";
import { useProfile } from "../../data/profiles.tsx";
import { formatDuration } from "../../model/format.ts";
import { type FlameLayout, flameLayout } from "../../model/profile/flame.ts";
import { functionPath, placeLabel } from "../../model/profile/labels.ts";
import { profileReference } from "../../model/profile/reference.ts";
import {
  selectProfile,
  setProfileFocused,
  setProfileMaximized,
  useProfileFocused,
  useProfileSelection,
} from "../../model/profile/store.ts";
import { useOpenTrace } from "../../model/openTrace.ts";
import type { TracesSessionKey } from "../../model/session.ts";
import type { TracesSlotProps } from "../slots.ts";
import { useAddToSession } from "../useAddToSession.tsx";
import { FRAMES } from "./flameDraw.ts";
import { useFlamePalette } from "./palette.ts";
import { type ProfilePlace, useProfilePlace } from "./placement.ts";
import { MINIMAP, ProfileBody } from "./ProfileBody.tsx";
import { ProfileHeader } from "./ProfileHeader.tsx";
import { Failed, Reading, Recording } from "./ProfileStates.tsx";

/** The checkout the session works in, for paths the Editor opens. */
const useCheckout = (at: TracesSessionKey) =>
  useApp((s) => s.hostModels[at.hostKey]?.sessions.get(at.sessionId)?.session.cwd ?? null);

/** ⌘L adds the Profile while focus is in the panel, or when no trace is open to take it. */
const useAddProfile = (
  at: TracesSessionKey,
  detail: ProfileDetail | null,
  frame: number | null,
  checkout: string | null,
  active: boolean
) => {
  const add = useAddToSession(at);
  const commands = useCommands();

  const run = useCallback(() => {
    if (detail === null) return;
    const node = frame === null ? undefined : detail.nodes[frame];

    add(profileReference(detail, node === undefined ? null : node, checkout), "profile");
  }, [add, detail, frame, checkout]);

  useEffect(() => {
    return detail === null || !active
      ? undefined
      : commands.register({ "traces.addToSession": { run } });
  }, [commands, detail, active, run]);

  return run;
};

/** What a screen reader hears as the keyboard walks the chart: "fetchRate · fx.ts:23 · 670 ms · level 4". */
const frameAnnouncement = (
  detail: ProfileDetail,
  layout: FlameLayout,
  frame: number,
  fn: ProfileFunction,
  checkout: string | null
) => {
  const level = (layout.depth[layout.positionOf[frame] ?? 0] ?? 0) + 1;
  const ms = detail.nodes[frame]?.durationMs ?? 0;

  return `${fn.name} · ${placeLabel(fn, checkout)} · ${formatDuration(ms)} · level ${level}`;
};

/** ENG-704: V8 hides code it optimised before the attach, so a hot timer loop reads as its caller. */
export const LATE_ATTACH_NOTE =
  "An attached profile can miss code already running hot before it began, such as a timer loop that shows only as listOnTimeout. Restart with profiling records it from the start.";

/** What stands in for the chart while there is none: recording, reading, failed. */
const Waiting = ({
  name,
  status,
  loaded,
  place,
}: {
  readonly name: string;
  readonly status: ProfileDetail["profile"]["status"];
  readonly loaded: ReturnType<typeof useProfile>;
  readonly place: ProfilePlace;
}) => {
  const density = useApp((s) => s.density);

  if (loaded.status === "failed")
    return <Failed message={loaded.error.message} fix={loaded.error.fix} />;

  if (status === "recording") return <Recording name={name} />;

  if (loaded.status === "loading")
    return (
      <Reading minimap={place === "main" ? MINIMAP[density] : 32} rowHeight={FRAMES[density]} />
    );

  return null;
};

const Shown = ({
  at,
  workspaceId,
  traceId,
  profile,
  place,
}: Pick<TracesSlotProps, "at" | "workspaceId" | "traceId"> & {
  readonly profile: ProfileDetail["profile"];
  readonly place: ProfilePlace;
}) => {
  const loaded = useProfile(at, profile);
  const detail = loaded.status === "ready" ? loaded.value : null;
  const trace = useOpenTrace(at, traceId);
  const checkout = useCheckout(at);
  const { frame, maximized } = useProfileSelection(at);
  const focused = useProfileFocused(at);
  const palette = useFlamePalette();
  const { hostKey, sessionId } = at;

  useEffect(() => () => setProfileFocused({ hostKey, sessionId }, false), [hostKey, sessionId]);
  const layout = useMemo(() => (detail === null ? null : flameLayout(detail)), [detail]);
  const openInEditor = useOpenInEditor();
  const add = useAddProfile(at, detail, frame, checkout, focused || trace === null);

  const frameFn =
    detail === null || layout === null || frame === null
      ? null
      : (detail.hotFunctions[layout.functionOf[frame] ?? -1] ?? null);

  const open = (fn: ProfileFunction) => {
    const path = functionPath(fn, checkout);

    if (path !== null)
      openInEditor({
        hostKey: at.hostKey,
        root: checkout,
        workspaceId: WorkspaceId.make(workspaceId),
        path,
        line: fn.line,
        column: null,
      });
  };

  return (
    <section
      aria-label="Profile"
      data-testid="profile-panel"
      data-place={place}
      className={cn(
        "bg-panel flex flex-col",
        place === "main" ? "min-h-0 flex-1" : "border-hairline shrink-0 border-t"
      )}
      onFocus={() => setProfileFocused(at, true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setProfileFocused(at, false);
      }}
    >
      <ProfileHeader
        profile={profile}
        trace={trace}
        place={place}
        maximized={maximized}
        frameFn={frameFn}
        checkout={checkout}
        onOpen={open}
        onAdd={detail === null ? null : add}
        onMaximize={(next) => setProfileMaximized(at, next)}
        onBack={() => selectProfile(at, null)}
        onClose={() => selectProfile(at, null)}
      />
      {profile.origin === "attach" && profile.runtime === "node" ? (
        <p
          className="px-panel text-caption text-text-subtle pt-1 pb-1"
          data-testid="profile-attach-note"
        >
          {LATE_ATTACH_NOTE}
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite" data-testid="profile-frame-announce">
        {detail === null || layout === null || frame === null || frameFn === null
          ? ""
          : frameAnnouncement(detail, layout, frame, frameFn, checkout)}
      </p>
      {detail !== null && layout !== null ? (
        <ProfileBody
          at={at}
          detail={detail}
          summary={profile}
          layout={layout}
          trace={trace}
          checkout={checkout}
          place={place}
          palette={palette}
          onOpen={open}
        />
      ) : (
        <Waiting
          name={profile.service ?? profile.command}
          status={profile.status}
          loaded={loaded}
          place={place}
        />
      )}
    </section>
  );
};

/**
 * The open Profile where it belongs. TracesMode mounts it once in each place it can sit (`place`);
 * without one it shows wherever its placement says.
 */
export const ProfilePanel = ({
  at,
  workspaceId,
  traceId,
  place: slot,
}: TracesSlotProps & { readonly place?: ProfilePlace }) => {
  const { profile } = useProfileSelection(at);
  const place = useProfilePlace(at, traceId);

  if (profile === null || place === null || (slot !== undefined && slot !== place)) return null;

  return (
    <Shown
      key={profile.id}
      at={at}
      workspaceId={workspaceId}
      traceId={traceId}
      profile={profile}
      place={place}
    />
  );
};
