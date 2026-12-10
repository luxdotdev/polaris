/** The Settings nav (DESIGN.md, Settings): its groups, their sections, and each page's one line. */
import { clientCopy } from "../../../../shared/clientCopy.ts";
import type { SettingsSection } from "../../../routes/selection.ts";

export interface SectionInfo {
  readonly id: SettingsSection;
  readonly title: string;
  /** The page's one `body` line: what it controls. */
  readonly blurb: string;
  /** Words the K menu matches on besides the title. */
  readonly keywords: ReadonlyArray<string>;
}

interface GroupSource {
  readonly title: string;
  readonly sections: ReadonlyArray<SectionInfo>;
}

const GROUPS: ReadonlyArray<GroupSource> = [
  {
    title: "General",
    sections: [
      {
        id: "account",
        title: "Polaris accounts",
        blurb: "Accounts for sharing sessions and constellations.",
        keywords: [
          "account",
          "sharing",
          "share",
          "sign in",
          "commit email",
          "polaris cloud",
          "server",
        ],
      },
      {
        id: "appearance",
        title: "Appearance",
        blurb: `Theme, density, and fonts on ${clientCopy().machine}.`,
        keywords: [
          "theme",
          "dark",
          "light",
          "density",
          "text size",
          "font",
          "motion",
          "colourblind",
        ],
      },
      {
        id: "views",
        title: "Views",
        blurb: `Which views sit in the title bar on ${clientCopy().machine}.`,
        keywords: [
          "view preset",
          "preset",
          "minimal",
          "full-stack",
          "security",
          "all-in",
          "all views",
          "custom",
          "modes",
          "title bar",
          "hide",
          "data",
          "traces",
          "requests",
          "vulnerabilities",
          "exposure",
        ],
      },
      {
        id: "keyboard",
        title: "Keyboard",
        blurb: `Keyboard shortcuts on ${clientCopy().machine}.`,
        keywords: ["shortcuts", "keybindings", "rebind", "keys"],
      },
      {
        id: "sessions",
        title: "Sessions",
        blurb: "How new agent sessions start and what happens while they run.",
        keywords: [
          "worktree",
          "setup",
          "dependencies",
          "branch",
          "prefix",
          "in place",
          "output",
          "notifications",
          "needs you",
          "review requested",
          "archive",
          "hidden",
          "remove workspace",
          "accept",
          "commit",
          "main",
        ],
      },
      {
        id: "workspaces",
        title: "Workspaces",
        blurb: "Which workspaces language tooling may run code in, on each host.",
        keywords: ["trust", "trusted", "untrusted", "language tooling", "typescript", "plugins"],
      },
      {
        id: "editor",
        title: "Editor",
        blurb: `Editing, tab completion, and language tooling on ${clientCopy().machine}.`,
        keywords: [
          "vim",
          "autosave",
          "save",
          "keys",
          "code",
          "language",
          "formatter",
          "LSP",
          "trust",
          "SDK",
          "interpreter",
        ],
      },
      {
        id: "terminal",
        title: "Terminal",
        blurb: "Command completion and shell integration in terminals.",
        keywords: [
          "shell",
          "zsh",
          "bash",
          "fish",
          "command completion",
          "completion",
          "shell integration",
          "prompt",
          "fig",
        ],
      },
      {
        id: "telemetry",
        title: "Product telemetry",
        blurb:
          "Anonymous counts and timings sent to the Polaris team each hour. Never your code, prompts or names.",
        keywords: [
          "telemetry",
          "analytics",
          "metrics",
          "usage metrics",
          "crash reports",
          "cpu profiles",
          "privacy",
          "do not track",
          "DO_NOT_TRACK",
          "installation id",
          "anonymous",
        ],
      },
      {
        id: "traces",
        title: "Traces",
        blurb: "Where each workspace's traces go, and how commands run there are instrumented.",
        keywords: [
          "opentelemetry",
          "otel",
          "otlp",
          "tracing",
          "spans",
          "forward",
          "exporter",
          "collector",
          "axiom",
          "instrument",
          "node",
          "deno",
          "retention",
        ],
      },
    ],
  },
  {
    title: "Agents",
    sections: [
      {
        id: "harnesses",
        title: "Harnesses",
        blurb: "The agent programs Polaris drives on each host. Each keeps its own sign-in.",
        keywords: ["claude", "codex", "opencode", "sign in", "model", "effort", "permissions"],
      },
      {
        id: "memory",
        title: "Shared memory",
        blurb:
          "Review lessons shared across harnesses on one host. Lessons never sync between hosts.",
        keywords: ["memory.md", "lessons", "recall", "forget", "experimental"],
      },
      {
        id: "constellations",
        title: "Constellations",
        blurb: "Default harness and model for constellation workers.",
        keywords: [
          "constellation",
          "lead",
          "worker",
          "task",
          "backend",
          "infrastructure",
          "frontend",
          "ui",
          "design",
          "model",
        ],
      },
      {
        id: "usage",
        title: "Usage",
        blurb: "Tokens and estimated cost across hosts and harnesses.",
        keywords: ["tokens", "cost", "plan limits", "rate limit"],
      },
    ],
  },
  {
    title: "Machines",
    sections: [
      {
        id: "hosts",
        title: "Hosts",
        blurb: "The machines Polaris connects to over SSH.",
        keywords: ["machines", "ssh", "daemon", "add a host"],
      },
      {
        id: "attachments",
        title: "Attachments",
        blurb:
          "Pasted and dropped files are staged on the host that runs the session. Choose when each host deletes them.",
        keywords: ["files", "images", "staging", "cleanup", "clear", "disk"],
      },
      {
        id: "extensions",
        title: "Extensions",
        blurb: "Apps and devices paired with your hosts, such as Raycast or smart glasses.",
        keywords: [
          "pair",
          "pairing",
          "grant",
          "token",
          "qr",
          "raycast",
          "glasses",
          "revoke",
          "sdk",
        ],
      },
      {
        id: "devices",
        title: "Devices",
        blurb: "Linked devices that reach your hosts through the Polaris Relay.",
        keywords: ["phone", "mobile", "link", "qr", "relay", "remote", "unlink", "iphone"],
      },
      {
        id: "voice",
        title: "Voice",
        blurb: "Deepgram speech transcription keys for hosts used by listening extensions.",
        keywords: ["deepgram", "speech", "transcription", "dictation", "microphone", "key"],
      },
    ],
  },
  {
    title: "Review",
    sections: [
      {
        id: "reviewer",
        title: "Reviewer",
        blurb: "The harness and model that write the agent part of each risk summary.",
        keywords: ["review", "risk summary", "model", "effort", "codex", "claude", "override"],
      },
      {
        id: "github",
        title: "GitHub accounts",
        blurb: `GitHub accounts ${clientCopy().machine} uses for pull requests and reviews.`,
        keywords: ["github", "account", "owner", "organization", "sign in", "sso", "access"],
      },
    ],
  },
];

export interface SectionGroup {
  readonly title: string;
  readonly sections: ReadonlyArray<SettingsSection>;
}

export const SECTION_GROUPS: ReadonlyArray<SectionGroup> = GROUPS.map((g) => ({
  title: g.title,
  sections: g.sections.map((s) => s.id),
}));

export const SECTIONS: ReadonlyArray<SectionInfo> = [
  ...GROUPS.flatMap((g) => g.sections),
  {
    id: "about",
    title: "About",
    blurb: `Polaris on ${clientCopy().machine}.`,
    keywords: ["update", "version", "release", "restart"],
  },
];

const BY_ID = new Map(SECTIONS.map((s) => [s.id, s]));

export const sectionInfo = (id: SettingsSection): SectionInfo => {
  const found = BY_ID.get(id);

  if (found === undefined) throw new Error(`no settings section ${id}`);

  return found;
};
