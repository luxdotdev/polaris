/**
 * Settings (DESIGN.md, Settings; Chrome redesign, Paper X-J): replaces the three zones inside the
 * main window. A 264px nav on the ground, the page in one panel with its centred 680px column,
 * the horizon behind them; esc (outside an open menu or dialog) goes back to where the user was.
 */
import { nightlyCore } from "../updates/model.ts";
import {
  AsteriskIcon,
  BranchIcon,
  ChartColumnIcon,
  ChevronLeftIcon,
  CommandIcon,
  cn,
  ContrastIcon,
  FolderIcon,
  GridIcon,
  MicrophoneIcon,
  MobileIcon,
  Horizon,
  Kbd,
  Panel,
  PaperclipIcon,
  PixelPolarisIcon,
  PlugIcon,
  ServerIcon,
  TerminalIcon,
  UsersIcon,
} from "@polaris/ui";
import { type ReactNode, useEffect } from "react";
import { slots } from "../../../app/slots.tsx";
import type { SettingsRoute, SettingsSection } from "../../../routes/selection.ts";
import { useShellActions } from "../../../shell/hooks.ts";
import {
  PLACES,
  type PlaceRegistry,
  placeById,
  sectionEnabled,
  sectionInDesktopApp,
  settingsNav,
} from "../../mission-control/places/index.ts";
import { useSettings } from "../store.ts";
import { InDesktopApp } from "../../desktop-only/InDesktopApp.tsx";
import { sectionInfo } from "../model/sections.ts";
import { AttachmentsPage } from "../../attachments/index.ts";
import { DevicesPage } from "../../devices/index.ts";
import { ExtensionsPage } from "../../extensions/index.ts";
import { hasClientCapability } from "../../bridge.ts";
import { useUpdates } from "../updates/store.ts";
import { KeyboardPage } from "../keyboard/KeyboardPage.tsx";
import { AboutPage } from "./AboutPage.tsx";
import { AppearancePage } from "./AppearancePage.tsx";
import { GitHubPage } from "./GitHubPage.tsx";
import { PolarisAccountsPage } from "./PolarisAccountsPage.tsx";
import { MemoryPage } from "../memory/MemoryPage.tsx";
import { HarnessesPage } from "./HarnessesPage.tsx";
import { ReviewerPage } from "./ReviewerPage.tsx";
import { SessionsPage } from "./SessionsPage.tsx";
import { EditorPage } from "./EditorPage.tsx";
import { TerminalPage } from "./TerminalPage.tsx";
import { TracesPage, WaterfallGlyph } from "./TracesPage.tsx";
import { UsagePage } from "./UsagePage.tsx";
import { TelemetryPage } from "../telemetry/TelemetryPage.tsx";
import { VoicePage } from "./VoicePage.tsx";
import { WorkspacesPage } from "./WorkspacesPage.tsx";
import { ConstellationsPage } from "./ConstellationsPage.tsx";
import { ViewsPage } from "./ViewsPage.tsx";
import { ConstellationMark } from "../../sessions/glyphs.tsx";

/** A person in a circle: the Polaris accounts page. */
const AccountGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="opacity-90">
    <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="8" cy="6.5" r="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <path d="M4.6 12.4a4 4 0 0 1 6.8 0" fill="none" stroke="currentColor" strokeWidth="1.3" />
  </svg>
);

/** A switch, on: the Views page. */
const ViewsGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="opacity-90">
    <rect
      x="1.75"
      y="4.25"
      width="12.5"
      height="7.5"
      rx="3.75"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    />
    <circle cx="5.75" cy="8" r="1.75" fill="currentColor" />
  </svg>
);

const ICONS: Readonly<Record<SettingsSection, ReactNode>> = {
  account: <AccountGlyph />,
  appearance: <ContrastIcon />,
  views: <ViewsGlyph />,
  keyboard: <CommandIcon />,
  sessions: <BranchIcon />,
  workspaces: <FolderIcon />,
  editor: <CommandIcon />,
  terminal: <TerminalIcon />,
  traces: <WaterfallGlyph />,
  telemetry: <ChartColumnIcon />,
  harnesses: <GridIcon />,
  memory: <FolderIcon />,
  constellations: <ConstellationMark size={16} className="opacity-90" />,
  usage: <ChartColumnIcon />,
  hosts: <ServerIcon />,
  attachments: <PaperclipIcon />,
  extensions: <PlugIcon />,
  devices: <MobileIcon />,
  voice: <MicrophoneIcon />,
  reviewer: <AsteriskIcon />,
  github: <UsersIcon />,
  about: <PixelPolarisIcon />,
};

/** An open popover, menu, select, dialog or in-place confirm takes esc first. */
const layerOpen = () =>
  document.querySelector(
    "[data-keybinding-recorder], [data-radix-popper-content-wrapper], [role='dialog'], [data-slot='settings-confirm-row'][data-asking]"
  ) !== null;

const useEscapeCloses = (close: () => void) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || layerOpen()) return;
      event.preventDefault();
      close();
    };

    // Capture, so it runs before a Radix layer dismisses itself on the same key.
    window.addEventListener("keydown", onKey, true);

    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);
};

const NavItem = ({
  section,
  name,
  selected,
  onSelect,
}: {
  readonly section: SettingsSection;
  readonly name: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) => (
  <button
    type="button"
    aria-current={selected ? "page" : undefined}
    onClick={onSelect}
    className={cn(
      "h-row px-row-x text-label flex w-full shrink-0 cursor-default items-center gap-2.5 rounded-full border",
      selected
        ? "bg-panel border-hairline text-text-strong"
        : "text-text-default hover:bg-fill-hover border-transparent [&>svg]:text-text-subtle"
    )}
  >
    {ICONS[section]}
    {name}
  </button>
);

/** The foot's About row: the version, or "nightly", and whether an update is ready. */
const AboutNavItem = ({
  selected,
  onSelect,
}: {
  readonly selected: boolean;
  readonly onSelect: () => void;
}) => {
  const version = useSettings((s) => s.version);
  const update = useUpdates((s) => s.view);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "page" : undefined}
      className="px-row-x text-label text-text-default hover:bg-fill-hover rounded-row py-gap flex shrink-0 cursor-default items-center gap-2.5 text-left"
    >
      <PixelPolarisIcon size={16} className="text-starlight" />
      {/* On the dawn ridge the version darkens to keep its contrast (DESIGN.md, the horizon). */}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-baseline gap-2.5">
          About Polaris
          {/* A Nightly's version doesn't fit the foot; it reads "nightly" (Paper U2). */}
          <span
            className="font-regular font-mono text-[11px] leading-[14px] text-[light-dark(#4a4c52,var(--color-text-subtle))]"
            title={update?.version ?? version}
            data-testid="about-nav-version"
          >
            {nightlyCore(update?.version ?? version) === null
              ? (update?.version ?? version)
              : "nightly"}
          </span>
        </span>
        {hasClientCapability("updates") && update?.phase === "ready" ? (
          <span className="text-caption font-regular text-[light-dark(#4a4c52,var(--color-text-subtle))]">
            Update ready
          </span>
        ) : null}
      </span>
    </button>
  );
};

const placeName = (registry: PlaceRegistry, section: SettingsSection) =>
  placeById(registry, `settings.${section}`)?.name ?? section;

/**
 * The nav's sections, read from the registry of places (ADR 0141), so it lists exactly what
 * Mission Control finds. About gets the foot's row only when the registry puts it in the foot.
 */
export const SettingsNavList = ({
  registry = PLACES,
  current,
  onSelect,
}: {
  readonly registry?: PlaceRegistry;
  readonly current: SettingsSection;
  readonly onSelect: (section: SettingsSection) => void;
}) => {
  const nav = settingsNav(registry);

  const item = (section: SettingsSection) => (
    <NavItem
      key={section}
      section={section}
      name={placeName(registry, section)}
      selected={section === current}
      onSelect={() => onSelect(section)}
    />
  );

  return (
    <>
      {/* As the sidebar's list: it fades out above the horizon, so no row sits on its moon. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [mask-image:linear-gradient(to_bottom,black_calc(100%-96px),transparent_calc(100%-40px))] pb-20">
        {nav.groups.map((group) => (
          <div key={group.title} className="pb-panel flex flex-col">
            <h2 className="text-caption text-text-subtle px-row-x pb-1.5">{group.title}</h2>
            {group.sections.map(item)}
          </div>
        ))}
        {nav.foot.filter((section) => section !== "about").map(item)}
      </div>
      {nav.foot.includes("about") ? (
        <AboutNavItem selected={current === "about"} onSelect={() => onSelect("about")} />
      ) : null}
    </>
  );
};

const SettingsNav = ({ current }: { readonly current: SettingsSection }) => {
  const { openSettings, closeSettings } = useShellActions();

  return (
    <nav aria-label="Settings" className="px-gap flex w-[264px] shrink-0 flex-col py-3">
      <div className="px-gap flex flex-col gap-3.5 pt-1 pb-[18px]">
        <button
          type="button"
          onClick={closeSettings}
          className="text-label font-regular text-text-subtle hover:text-text-default flex h-6 cursor-default items-center gap-1.5"
        >
          <ChevronLeftIcon size={14} />
          <span className="flex-1 text-left">Back to orchestrate</span>
          <Kbd>esc</Kbd>
        </button>
        <h1 className="text-title text-text-strong font-medium">Settings</h1>
      </div>
      <SettingsNavList current={current} onSelect={(section) => openSettings(section)} />
    </nav>
  );
};

const Page = ({ route }: { readonly route: SettingsRoute }) => {
  switch (route.section) {
    case "about":
      return <AboutPage />;
    case "keyboard":
      return <KeyboardPage />;
    case "appearance":
      return <AppearancePage />;
    case "views":
      return <ViewsPage />;
    case "account":
      return <PolarisAccountsPage />;
    case "sessions":
      return <SessionsPage />;
    case "workspaces":
      return <WorkspacesPage />;
    case "editor":
      return <EditorPage />;
    case "terminal":
      return <TerminalPage />;
    case "traces":
      return <TracesPage />;
    case "telemetry":
      return <TelemetryPage />;
    case "memory":
      return <MemoryPage />;
    case "harnesses":
      return <HarnessesPage />;
    case "constellations":
      return <ConstellationsPage />;
    case "usage":
      return <UsagePage />;
    case "hosts":
      return <slots.SettingsHosts adding={route.adding} />;
    case "attachments":
      return <AttachmentsPage />;
    case "extensions":
      return <ExtensionsPage />;
    case "devices":
      return <DevicesPage />;
    case "voice":
      return <VoicePage />;
    case "reviewer":
      return <ReviewerPage />;
    case "github":
      return <GitHubPage adding={route.adding} />;
  }
};

/** Sunken strips and wells on the old pages take the panel's well, and `bg` is the panel. */
const PAGE = cn(
  "min-h-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto",
  "[--color-surface-sunken:var(--color-well)] [--color-bg:var(--color-panel)]"
);

/** A section this Client hides (a deep link, a stale route) lands on About instead. */
const shownRoute = (route: SettingsRoute): SettingsRoute =>
  sectionEnabled(route.section) || sectionInDesktopApp(route.section)
    ? route
    : { section: "about", adding: false };

export const SettingsPage = ({ route: requested }: { readonly route: SettingsRoute }) => {
  const { closeSettings } = useShellActions();
  const route = shownRoute(requested);

  useEscapeCloses(closeSettings);

  return (
    <main
      className="relative isolate flex min-h-0 min-w-0 flex-1 gap-2 pr-2"
      data-testid="settings"
    >
      <SettingsNav current={route.section} />
      <Panel className="mb-2 min-w-0 flex-1">
        <div className={PAGE} data-section={route.section}>
          {sectionInDesktopApp(route.section) ? (
            <InDesktopApp className="py-24" surface={sectionInfo(route.section).title} />
          ) : (
            <Page route={route} />
          )}
        </div>
      </Panel>
      <Horizon />
    </main>
  );
};
