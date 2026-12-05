/** The docs' table of contents: every page under /docs, in reading order. Each slug is content/docs/<slug>.mdx. */
export type DocPage = {
  readonly slug: string;
  readonly title: string;
  /** One sentence under the title, in search results and in the page's metadata. */
  readonly description: string;
  /** Extra words search should match, beyond the title and description. */
  readonly keywords?: readonly string[];
};

export type DocGroup = { readonly title: string; readonly pages: readonly DocPage[] };

export const docGroups: readonly DocGroup[] = [
  {
    title: "Start here",
    pages: [
      {
        slug: "install",
        title: "Install Polaris",
        description:
          "Download the Desktop App, let it set up this Mac as a host, and check that your agents can sign in.",
        keywords: ["download", "dmg", "windows", "onboarding", "setup"],
      },
      {
        slug: "first-session",
        title: "Your first agent session",
        description: "Open a folder, pick a harness, send a prompt, and answer the first approval.",
        keywords: ["start", "new session", "harness", "claude code", "codex", "prompt"],
      },
      {
        slug: "how-it-fits",
        title: "How Polaris fits together",
        description:
          "Hosts, daemons, workspaces, agent sessions and turns, and which part keeps working when you close the lid.",
        keywords: ["host", "daemon", "client", "workspace", "turn", "architecture"],
      },
    ],
  },
  {
    title: "The app",
    pages: [
      {
        slug: "orchestrate",
        title: "Orchestrate",
        description:
          "The main view: every agent session in a sidebar, the conversation in the middle, and its output on the right.",
        keywords: ["⌘1", "sidebar", "output", "workspace chips", "jump menu"],
      },
      {
        slug: "review",
        title: "Review",
        description:
          "Read an agent's changes or a pull request with the riskiest lines first, then accept, comment or merge.",
        keywords: ["⌘2", "risk", "findings", "severity", "reviewer", "pull request", "accept"],
      },
      {
        slug: "edit",
        title: "Edit",
        description:
          "The code editor on the host: files, changes, tab completion, edit predictions and inline blame.",
        keywords: ["⌘3", "editor", "tab completion", "edit predictions", "origins", "blame", "vim"],
      },
      {
        slug: "data-traces-requests",
        title: "Data, Traces and Requests",
        description:
          "Look at the database, the traces and the HTTP requests behind an agent's change.",
        keywords: ["⌘4", "⌘5", "⌘6", "sql", "database", "tracing", "http", "data source"],
      },
      {
        slug: "browser-simulator-terminal",
        title: "Browser, Simulator and Terminal",
        description:
          "Open the app an agent is building, run it on a phone simulator, or use a shell on the host.",
        keywords: ["browser", "simulator", "emulator", "terminal", "localhost", "computer use"],
      },
      {
        slug: "settings",
        title: "Settings",
        description: "Where each setting lives, and the defaults that are worth changing.",
        keywords: ["⌘,", "preferences", "appearance", "harnesses", "worktrees"],
      },
      {
        slug: "keyboard",
        title: "Keyboard shortcuts",
        description: "The shortcuts that save the most time, by view.",
        keywords: ["shortcuts", "keys", "keymap", "command palette"],
      },
    ],
  },
  {
    title: "Working with agents",
    pages: [
      {
        slug: "session-states",
        title: "Agent session states",
        description:
          "What each state in the sidebar means, what moves an agent session between states, and what you can do in each one.",
        keywords: ["working", "idle", "dormant", "failed", "limited", "in terminal", "archived"],
      },
      {
        slug: "approvals",
        title: "Approvals and Needs You",
        description:
          "How an agent asks for your permission or an answer, and how to reply from anywhere.",
        keywords: ["needs you", "approve", "deny", "permission mode", "grant", "secret"],
      },
      {
        slug: "composer",
        title: "The composer",
        description:
          "Steer a running turn, queue a follow-up, run slash commands and shell commands, and attach files.",
        keywords: [
          "slash commands",
          "skills",
          "shell",
          "attachments",
          "suggested replies",
          "steer",
        ],
      },
      {
        slug: "constellations",
        title: "Constellations",
        description:
          "Split one large change into tasks: a lead agent plans them, workers do them in parallel, and nothing merges until it passes review.",
        keywords: ["lead", "worker", "task", "attempt", "claim", "gate", "dag", "logbook"],
      },
      {
        slug: "visualizations",
        title: "Visualizations",
        description: "Interactive diagrams and charts that an agent draws inside the conversation.",
        keywords: ["charts", "diagrams", "visualize"],
      },
      {
        slug: "shared-sessions",
        title: "Shared sessions",
        description: "Let a teammate watch, comment on or steer one of your agent sessions.",
        keywords: ["share", "teammate", "collaborate", "polaris account"],
      },
    ],
  },
  {
    title: "Hosts and devices",
    pages: [
      {
        slug: "remote-hosts",
        title: "Add a remote host",
        description:
          "Run agents on any Mac or Linux machine you can reach over SSH, and keep them running when your laptop sleeps.",
        keywords: ["ssh", "linux", "server", "install daemon", "wsl"],
      },
      {
        slug: "connection-states",
        title: "Connection states",
        description:
          "What Connected, Reconnecting, Needs Attention and Offline mean, and how to fix each one.",
        keywords: ["offline", "reconnecting", "host key", "latency"],
      },
      {
        slug: "updates",
        title: "Updates and daemon upgrades",
        description:
          "How the Desktop App updates itself, and how it keeps the daemon on each host up to date.",
        keywords: ["update", "upgrade", "nightly", "channel", "version"],
      },
      {
        slug: "mobile",
        title: "The mobile app",
        description: "Answer approvals, read agent sessions and start new ones from your iPhone.",
        keywords: ["iphone", "ios", "link a device", "push", "widget", "live activity"],
      },
      {
        slug: "extensions",
        title: "Raycast, glasses and the SDK",
        description:
          "Reach your agent sessions from Raycast, Even Realities G2 glasses, the polaris command or your own code.",
        keywords: ["raycast", "even g2", "sdk", "cli", "pairing", "tailscale"],
      },
    ],
  },
  {
    title: "Reference",
    pages: [
      {
        slug: "words",
        title: "Words that sound alike",
        description: "Pairs of Polaris words that people mix up, and the difference between them.",
        keywords: ["glossary", "terms", "update vs upgrade", "approve vs accept"],
      },
    ],
  },
];

export const docPages: readonly DocPage[] = docGroups.flatMap((group) => group.pages);

export function findDoc(slug: string) {
  const index = docPages.findIndex((page) => page.slug === slug);
  const page = docPages[index];

  if (page === undefined) return undefined;
  const group = docGroups.find((g) => g.pages.some((page) => page.slug === slug));

  return {
    page,
    group: group?.title ?? "",
    previous: docPages[index - 1],
    next: docPages[index + 1],
  };
}
