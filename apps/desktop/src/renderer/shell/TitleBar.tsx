import {
  Button,
  Kbd,
  PlusIcon,
  SearchIcon,
  SegmentedControl,
  type SegmentedOption,
  Wordmark,
} from "@polaris/ui";
import type { Route } from "../../shared/api.ts";
import { visibleViews } from "../../shared/views.ts";
import { useSettings, VIEW_COPY } from "../features/settings/index.ts";
import { offeredViews, viewOffered } from "../features/settings/model/views.ts";
import { isWindows } from "../../shared/platform.ts";
import { useRequestedCount } from "../features/pulls/store.ts";
import { NeedsYouPopover, useNeedsYouCount } from "../features/needs-you/index.ts";
import { useTracesUnavailable } from "../features/traces/index.ts";
import { MISSION_CONTROL_COPY } from "../features/mission-control/index.ts";
import { Stage, stageOf } from "../routes/stage.ts";
import { useSelection, useShellActions } from "./hooks.ts";
import { hasClientCapability } from "../features/bridge.ts";
import { preloadEditor } from "../features/editor/preload.ts";
import { modeWarmup } from "../app/warmModes.ts";
import { OfflineIndicator } from "./HostState.tsx";
import { AppMenuButton, CaptionSpace } from "./windowsChrome.tsx";
import { FeedbackButton } from "../feedback/index.ts";

const reachForModes = () => {
  if (hasClientCapability("editor")) preloadEditor();
  modeWarmup.now();
};

/**
 * The title bar (DESIGN.md, Titlebar; Chrome redesign): on the ground with no fill. On macOS
 * the lockup after the traffic lights; on Windows the lockup as the app menu, with the native
 * caption buttons over the right end. Then the mode pill tabs (⌘1–6), the offline indicator,
 * Mission Control's field (K), Send feedback (⌥⌘/, every mode) and, outside Review, New session
 * (⌘N) in Starlight. While Settings is open
 * no mode is selected; picking one leaves Settings for it. The switch holds the views Settings →
 * Views shows; a hidden view opened elsewhere sits dashed at its end until the user leaves it.
 * As the window narrows the field shrinks, then New session, the wordmark and the field become
 * icons, so nothing leaves the window.
 */
export const TitleBar = () => {
  const nativeMenus = hasClientCapability("nativeMenus");
  const windows = nativeMenus && isWindows();
  const selection = useSelection();
  const { mode, hostKey } = selection;
  const stage = stageOf(selection);
  const inSettings = Stage.$is("Settings")(stage);
  const { setMode, openJump, startNewSession } = useShellActions();
  const waiting = useNeedsYouCount();
  const requested = useRequestedCount();
  const tracesUnavailable = useTracesUnavailable(hostKey);
  const views = useSettings((s) => s.views);

  const all: Readonly<Record<Route, SegmentedOption<Route>>> = {
    orchestrate: {
      value: "orchestrate",
      label: VIEW_COPY.orchestrate.label,
      badge:
        waiting > 0 ? (
          <NeedsYouPopover>
            <span
              aria-label={`${waiting} need you`}
              // Paper 11U-0: 18px, radius 6, 5px sides, the needs-you wash.
              className="rounded-control bg-needs-you/12 text-micro text-needs-you-text tabular flex h-[18px] min-w-[18px] items-center justify-center px-[5px] font-medium"
            >
              {waiting}
            </span>
          </NeedsYouPopover>
        ) : undefined,
    },
    review: {
      value: "review",
      label: VIEW_COPY.review.label,
      badge:
        requested > 0 ? (
          // Paper R3: a plain count, no wash; review requests aren't sessions that need you.
          <span
            aria-label={`${requested} review requested`}
            className="text-micro text-text-subtle tabular"
          >
            {requested}
          </span>
        ) : undefined,
    },
    edit: { value: "edit", label: VIEW_COPY.edit.label },
    data: { value: "data", label: VIEW_COPY.data.label },
    traces: {
      value: "traces",
      // A disabled segment still shows its title, so the reason is on hover.
      label: <span title={tracesUnavailable ?? undefined}>Traces</span>,
      disabled: tracesUnavailable !== null,
    },
    // An older Daemon is explained inside the view, so its ⌘n always opens it.
    requests: { value: "requests", label: VIEW_COPY.requests.label },
    vulnerabilities: { value: "vulnerabilities", label: VIEW_COPY.vulnerabilities.label },
    exposure: { value: "exposure", label: VIEW_COPY.exposure.label },
  };

  const shown = offeredViews(visibleViews(views));
  const visiting = !inSettings && !shown.includes(mode) && viewOffered(mode);
  const modes = shown.map((id) => all[id]);

  if (visiting) modes.push({ ...all[mode], dashed: true });

  return (
    <header
      className={`app-drag flex h-13 shrink-0 items-center gap-5 max-[920px]:gap-1.5 ${windows ? "pl-3" : "pr-4 pl-4 max-[920px]:pr-2.5"}`}
    >
      {windows ? (
        <AppMenuButton />
      ) : (
        <>
          {/* The native traffic lights sit here (window.ts); fixed, never density-scaled. */}
          {nativeMenus ? <span className="w-[60px] shrink-0" aria-hidden /> : null}
          <Wordmark className="shrink-0 max-[920px]:[&>span]:hidden" />
        </>
      )}
      {/* Reaching for the switch warms every mode's chunk and Edit's grammars (ENG-905). */}
      <div
        className="app-no-drag flex shrink-0"
        onPointerEnter={reachForModes}
        onFocus={reachForModes}
      >
        <SegmentedControl
          aria-label="Mode"
          pill
          options={modes}
          value={inSettings ? null : mode}
          onValueChange={setMode}
        />
      </div>
      <span className="flex-1" />
      <OfflineIndicator />
      <button
        type="button"
        onClick={openJump}
        className="app-no-drag bg-panel text-body text-text-faint flex h-[34px] w-[300px] min-w-[34px] cursor-default items-center gap-2.5 rounded-full pr-1.5 pl-3.5 max-[820px]:w-[34px] max-[820px]:shrink-0 max-[820px]:justify-center max-[820px]:px-0"
        aria-label={MISSION_CONTROL_COPY.field}
      >
        <SearchIcon size={14} />
        <span className="min-w-0 flex-1 truncate text-left max-[820px]:hidden">
          {MISSION_CONTROL_COPY.field}
        </span>
        <Kbd className="max-[820px]:hidden">K</Kbd>
      </button>
      {hasClientCapability("clientTelemetry") && (
        <FeedbackButton view={inSettings ? "settings" : mode} />
      )}
      {/* Review has no New session (Paper R1); ⌘N still starts one. */}
      {!Stage.$is("Review")(stage) && (
        // Starlight fills New session and Send, nothing else (DESIGN.md, Chrome redesign: Controls).
        <Button
          variant="primary"
          className="app-no-drag bg-starlight hover:bg-starlight/90 h-[34px] shrink-0 gap-2 rounded-full pr-4 pl-[13px] font-medium text-[light-dark(#ffffff,#0d1830)] max-[1040px]:w-[34px] max-[1040px]:px-0"
          aria-label="New session"
          title="New session"
          disabled={hostKey === null}
          onClick={startNewSession}
        >
          <PlusIcon size={14} />
          <span className="max-[1040px]:hidden">New session</span>
        </Button>
      )}
      {/* Windows draws its caption buttons over this space (main/chrome.ts). */}
      {windows && <CaptionSpace />}
    </header>
  );
};
