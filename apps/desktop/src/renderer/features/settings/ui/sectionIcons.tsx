/** Each Settings section's nav glyph. */
import {
  AsteriskIcon,
  BranchIcon,
  ChartColumnIcon,
  CommandIcon,
  ContrastIcon,
  FolderIcon,
  GridIcon,
  MicrophoneIcon,
  MobileIcon,
  PaperclipIcon,
  PixelPolarisIcon,
  PlugIcon,
  ServerIcon,
  TerminalIcon,
  UsersIcon,
} from "@polaris/ui";
import type { ReactNode } from "react";
import type { SettingsSection } from "../../../routes/selection.ts";
import { ConstellationMark } from "../../sessions/glyphs.tsx";
import { WaterfallGlyph } from "./TracesPage.tsx";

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

export const SECTION_ICONS: Readonly<Record<SettingsSection, ReactNode>> = {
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
