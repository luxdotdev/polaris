/** The settings on each page by the titles they show, for the nav's search. */
import type { SettingsSection } from "../../../routes/selection.ts";
import { hasClientCapability } from "../../bridge.ts";

type Titles = Readonly<Partial<Record<SettingsSection, ReadonlyArray<string>>>>;

export const SETTING_TITLES: Titles = {
  account: ["Sharing account per workspace", "Use your own server"],
  appearance: ["Text size", "Density", "Code font", "Colourblind-safe diffs", "Reduce motion"],
  views: ["Preset"],
  keyboard: ["Shortcuts"],
  sessions: [
    "Start on a new worktree",
    "Branch prefix",
    "Accepting work",
    "Open output on a turn's first edit",
    "Collapse finished work",
    "Advanced view",
    "Suggested replies",
    "Schedule times",
    "Visuals",
    "Idle compaction",
    "Minimum context",
    "Archive dormant sessions",
    "Delete merged branches",
    "Unpinned workspaces",
    "Worker worktree setup",
    "Working verbs",
  ],
  workspaces: ["Language tooling trust"],
  editor: [
    "Vim mode",
    "Autosave after a short pause",
    "Format on save",
    "Inline diagnostics",
    "Inline blame",
    "Commit messages",
    "Tab completion",
    "Aggressiveness",
    "Accept key",
    "Prediction history",
    "Model folder",
    "Languages",
    "Download language tools automatically",
    "External images in Markdown previews",
    "Custom language servers",
    "Executable overrides",
  ],
  terminal: ["Command completion", "Shell integration"],
  telemetry: ["Usage metrics", "Crash reports", "Last report", "Installation IDs"],
  traces: ["Copy traces into Polaris", "Forward traces to", "Instrument automatically"],
  harnesses: ["Readiness", "Model", "Effort", "Permissions"],
  memory: ["Shared memory on this host", "Memory files"],
  constellations: [
    "Workers start on",
    "Inspector",
    "Start constellations with a navigator",
    "A navigator's lead starts on",
    "Workers at once",
    "Permissions",
  ],
  usage: [
    "Plan limits",
    "Tokens",
    "By constellation",
    "By host",
    "Check plan limits",
    "Read limits from CodexBar",
  ],
  hosts: [
    "Capacity",
    "Workers at once",
    "Resources",
    "Remote access",
    "Run tab completion on",
    "Daemon upgrades",
    "Name, ssh-agent, remote command",
    "Export diagnostics",
  ],
  attachments: ["Delete attachments"],
  devices: ["Linked devices"],
  voice: ["Deepgram key", "Extensions allowed voice"],
  reviewer: [
    "Walkthrough",
    "When a pull request opens in Review",
    "When you open an agent session in Review or accept its turns",
    "Write a walkthrough",
    "Ask first for large changes",
    "Review instructions",
  ],
  github: ["GitHub Enterprise", "Account per owner"],
  about: ["Developer mode"],
};

/** Settings only the Desktop App shows (ENG-1705). */
export const DESKTOP_SETTING_TITLES: Titles = {
  sessions: [
    "When a session needs you",
    "When a constellation needs you",
    "When your review is requested",
    "When a turn finishes",
    "Quiet my phone while I'm at this computer",
  ],
  about: ["Check for updates automatically", "Channel", "Command line"],
};

export const settingTitles = (section: SettingsSection): ReadonlyArray<string> => [
  ...(SETTING_TITLES[section] ?? []),
  ...(hasClientCapability("localHostRpcs") ? (DESKTOP_SETTING_TITLES[section] ?? []) : []),
];
