import { CommandInstallSetup } from "../features/command-install/CommandInstall.tsx";
/** Layout F: title bar, the adaptive top bar, then Input → Intent → Output (ENG-177). */
import { cn, Horizon } from "@polaris/ui";
import { useEffect, useState } from "react";
import { FileFinder, WorkspaceSearch } from "../features/editor-finder/index.ts";
import { EditorRequests } from "../features/editor-links/index.ts";
import { LazyInline } from "../features/editor-inline/index.ts";
import { useOnboardingState, Welcome } from "../features/onboarding/index.ts";
import { DataMode } from "../features/data/index.ts";
import { TracesMode } from "../features/traces/index.ts";
import { RequestsMode } from "../features/requests/index.ts";
import { VulnerabilitiesMode } from "../features/vulnerabilities/index.ts";
import { ExposureMode } from "../features/exposure/index.ts";
import { EditMode } from "../features/editor/explorer/index.ts";
import { Arcade } from "../features/arcade/index.ts";
import { CommandPalette } from "../features/palette/index.ts";
import { PaneBoundary } from "../features/crash/index.ts";
import { preloadReview } from "../features/review/index.ts";
import { SettingsPage } from "../features/settings/index.ts";
import { useTerminalKey } from "../features/terminal/index.ts";
import { closeReviewSubject, useReviewSubject } from "../routes/review.ts";
import { Overlay, Stage, stageOf, viewedOf } from "../routes/stage.ts";
import { sessionKey } from "../store/store.ts";
import { Columns } from "../shell/Columns.tsx";
import { ShortcutHelp } from "../shell/ShortcutHelp.tsx";
import { useNav, useSelection, useShellActions } from "../shell/hooks.ts";
import { Sidebar } from "../shell/sidebar/Sidebar.tsx";
import { TitleBar } from "../shell/TitleBar.tsx";
import { TopBar } from "../shell/TopBar.tsx";
import { hasClientCapability } from "../features/bridge.ts";
import { InDesktopApp } from "../features/desktop-only/InDesktopApp.tsx";
import { VIEW_COPY, viewOffered } from "../features/settings/model/views.ts";
import { slots } from "./slots.tsx";
import { warmModes } from "./warmModes.ts";

const MODE_VIEWS = {
  edit: EditMode,
  data: DataMode,
  traces: TracesMode,
  requests: RequestsMode,
  vulnerabilities: VulnerabilitiesMode,
  exposure: ExposureMode,
} as const;

/** Review: the subject open (`routes/review.ts`), or the pull request list. */
const Review = () => {
  const subject = useReviewSubject();
  const { openSettings } = useShellActions();

  // The Review view's chunk loads while the pull request list is on screen.
  useEffect(preloadReview, []);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <PaneBoundary pane="review" resetOn={subject}>
        {subject === null ? (
          <slots.PullRequests onAddAccount={() => openSettings("github", { adding: true })} />
        ) : (
          <slots.ReviewSubject subject={subject} onBack={closeReviewSubject} />
        )}
      </PaneBoundary>
    </main>
  );
};

/** The session on stage, a shared one included, so moving to another resets a crashed pane. */
export const shownSessionKey = (stage: Stage): string | null => {
  const viewed = viewedOf(stage);

  return viewed === null ? null : sessionKey(viewed.hostKey, viewed.sessionId);
};

/**
 * Settings replaces the three zones (DESIGN.md, Settings); otherwise the mode's view. Each pane
 * has its own keyed boundary, so a crash stays in it (ENG-757).
 */
const Body = () => {
  const selection = useSelection();
  const stage = stageOf(selection);

  if (Stage.$is("Settings")(stage)) {
    return (
      <PaneBoundary key="settings" pane="settings">
        <SettingsPage route={stage.route} />
      </PaneBoundary>
    );
  }

  if (Stage.$is("Review")(stage)) return <Review key="review" />;

  if (Stage.$is("View")(stage) && viewOffered(stage.mode)) {
    const View = MODE_VIEWS[stage.mode];

    return (
      <PaneBoundary key={stage.mode} pane={stage.mode}>
        <View />
      </PaneBoundary>
    );
  }

  // A Desktop App only view reached by a link or saved selection says where it is (ENG-1705).
  if (Stage.$is("View")(stage) && stage.mode !== "edit") {
    return (
      <main className="grid min-h-0 flex-1 place-items-center">
        <InDesktopApp surface={VIEW_COPY[stage.mode].name} />
      </main>
    );
  }

  const shown = shownSessionKey(stage);

  // Panels on a ground, the horizon behind them along the window's foot (DESIGN.md, Chrome redesign).
  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      <TopBar />
      <main className="flex min-h-0 flex-1 gap-2 pr-2">
        <Sidebar />
        <PaneBoundary pane="session" resetOn={shown}>
          <Columns />
        </PaneBoundary>
      </main>
      <Horizon />
    </div>
  );
};

/** In Edit, toasts also clear the status bar under the Terminal strip (DESIGN.md, Toasts). */
/** Edit is on stage: its view, not Settings over it. */
export const useInEdit = () => {
  const stage = stageOf(useSelection());

  return Stage.$is("View")(stage) && stage.mode === "edit" && hasClientCapability("editor");
};

export const useEditToastInset = () => {
  const edit = useInEdit();

  useEffect(() => {
    if (!edit) return;
    const root = document.documentElement.style;

    root.setProperty("--toast-inset-bottom", "70px");

    return () => {
      root.removeProperty("--toast-inset-bottom");
    };
  }, [edit]);
};

/** Mounted with the shell itself, so the warm-up waits for its first paint (ENG-905). */
const WarmModes = () => {
  useEffect(warmModes, []);

  return null;
};

/** The selection bar, ⌘I and ⌘L live with the editor: mounted, and loaded, only in Edit. */
const InlineInEdit = () => (useInEdit() ? <LazyInline /> : null);

export const Shell = () => {
  const jumpOpen = useNav((s) => Overlay.$is("Jump")(s.overlay));
  const { setJumpOpen } = useShellActions();

  useTerminalKey();
  useEditToastInset();
  const welcome = useOnboardingState((s) => s.welcome);
  // Set once Welcome has shown in this window, so only the shell that follows it fades in.
  const [justOnboarded, setJustOnboarded] = useState(false);

  if (welcome === "show" && !justOnboarded) setJustOnboarded(true);

  // Until the settings say, a plain frame: the welcome never flashes for a returning user.
  if (welcome === "unknown") return <div className="bg-ground h-full" />;

  if (welcome === "show") return <Welcome />;

  return (
    <div
      className={cn(
        "bg-ground flex h-full flex-col",
        justOnboarded && "animate-in fade-in-0 duration-200 ease-out"
      )}
    >
      <TitleBar />
      {hasClientCapability("machines") ? <CommandInstallSetup /> : null}
      <Body />
      <slots.MissionControl open={jumpOpen} onOpenChange={setJumpOpen} />
      <CommandPalette />
      <Arcade />
      <slots.OpenFolder />
      <ShortcutHelp />
      {hasClientCapability("editor") ? (
        <>
          <FileFinder />
          <WorkspaceSearch />
          <InlineInEdit />
          <EditorRequests />
        </>
      ) : null}
      <WarmModes />
    </div>
  );
};
