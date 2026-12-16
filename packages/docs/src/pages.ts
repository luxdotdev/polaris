/** The docs' table of contents: every page under /docs, in reading order. Each slug is apps/site/content/docs/<slug>.mdx. */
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
        slug: "tldr",
        title: "Polaris in two minutes",
        description:
          "Set up in three steps, start a constellation, and the features you reach by asking your agent.",
        keywords: [
          "tldr",
          "quick start",
          "summary",
          "constellation",
          "mcp",
          "tools",
          "cheat sheet",
        ],
      },
      {
        slug: "tour",
        title: "A day with Polaris",
        description:
          "What it is like to run several agents at once: from the morning's first prompt to the last review, at your desk and away from it.",
        keywords: ["tour", "overview", "workflow", "what is polaris"],
      },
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
        slug: "views",
        title: "Views and view presets",
        description:
          "Choose which views sit in the title bar: Minimal, Full-stack, Security or All-in, then adjust. Hiding a view never takes tools from your agents.",
        keywords: [
          "view preset",
          "minimal",
          "full-stack",
          "security",
          "all-in",
          "custom",
          "title bar",
          "⌘1",
        ],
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
      {
        slug: "sending-feedback",
        title: "Sending feedback",
        description:
          "Send a message, crash context or opt-in diagnostics to the Polaris team from the Desktop App, and see what is sent.",
        keywords: [
          "feedback",
          "⌥⌘/",
          "crash prompt",
          "crash signature",
          "diagnostics",
          "send anonymously",
          "what's sent",
        ],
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
        slug: "schedules",
        title: "Schedules",
        description:
          "Send a message or start an agent session at a set time, once or repeating, with no app open: make one in the Desktop App or let an agent make one.",
        keywords: [
          "schedule",
          "cron",
          "timer",
          "repeat",
          "recurring",
          "at a time",
          "time zone",
          "grace period",
          "schedule grant",
        ],
      },
      {
        slug: "subagents",
        title: "Subagents",
        description:
          "Spawn a helper on any harness and model inside a turn, watch and steer it under its parent, and get its report back.",
        keywords: [
          "subagent",
          "polaris subagent",
          "harness subagent",
          "second opinion",
          "moon",
          "background",
          "delivery",
          "depth",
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
        slug: "loops",
        title: "Loops",
        description:
          "A constellation task that repeats in rounds until a check passes, such as a clean lint, passing tests or no open High vulnerabilities, or until its cap.",
        keywords: ["loop", "round", "until", "cap", "check", "fix until clean"],
      },
      {
        slug: "agent-tools",
        title: "What your agent can do in Polaris",
        description:
          "Ask your agent for Polaris docs, earlier sessions, code origins, new sessions, notifications, secrets and settings.",
        keywords: [
          "history",
          "search history",
          "memory",
          "compaction",
          "origins",
          "notify",
          "start session",
          "mcp",
          "tools",
          "profile",
        ],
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
    title: "Security work",
    pages: [
      {
        slug: "security",
        title: "Security work in Polaris",
        description:
          "Audit, fix and verify with agents: gated security models, the Security view preset, and how sweeps, vulnerabilities, exposure and loops fit together.",
        keywords: [
          "security",
          "audit",
          "claude mythos",
          "daybreak",
          "cvp",
          "gated model",
          "defensive",
        ],
      },
      {
        slug: "vulnerabilities",
        title: "Vulnerabilities and sweeps",
        description:
          "What agents find when they sweep a workspace, how a fix is verified by an independent sweep, imports from SARIF and Codex Security, and paired sweeps in a constellation.",
        keywords: [
          "⌘7",
          "vulnerability",
          "sweep",
          "severity",
          "sarif",
          "codex security",
          "paired sweeps",
          "dismiss",
        ],
      },
      {
        slug: "exposure",
        title: "Exposure",
        description:
          "Every route a service serves, whether the code says it needs signing in, and what a live probe without signing in actually got back.",
        keywords: ["⌘8", "routes", "auth", "probe", "origin", "services", "attack surface"],
      },
    ],
  },
  {
    title: "Hosts",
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
    ],
  },
  {
    title: "Mobile App",
    pages: [
      {
        slug: "mobile",
        title: "Polaris on your phone",
        description:
          "Your agents keep working while you are away from your desk. The Mobile App keeps you with them.",
        keywords: ["iphone", "ios", "mobile app", "phone"],
      },
      {
        slug: "mobile-link",
        title: "Link your phone",
        description: "Link the Mobile App to your hosts once, through the Polaris Relay.",
        keywords: ["link a device", "pair", "relay", "qr", "unlink"],
      },
      {
        slug: "mobile-home",
        title: "Home and your agent sessions",
        description: "See every agent across every host at a glance, and read any conversation.",
        keywords: ["home", "sessions", "inbox", "hosts"],
      },
      {
        slug: "mobile-attention",
        title: "Answer from anywhere",
        description:
          "Notifications, approvals, Live Activities and widgets: answer an agent in seconds and put the phone away.",
        keywords: ["push", "notification", "approve", "widget", "live activity", "lock screen"],
      },
      {
        slug: "mobile-sessions",
        title: "Start and steer agent sessions",
        description:
          "Start new work from the phone, talk to an agent by voice, and send screenshots.",
        keywords: ["new session", "voice", "dictation", "attachments", "composer"],
      },
      {
        slug: "mobile-review",
        title: "Review and constellations on the go",
        description: "Read a diff, accept a claim and follow a constellation from your phone.",
        keywords: ["review", "diff", "constellation", "accept", "send back"],
      },
    ],
  },
  {
    title: "Extensions",
    pages: [
      {
        slug: "extensions",
        title: "Extensions",
        description:
          "Bring your agents into the tools you already use, decide what each one may do, and build your own.",
        keywords: ["extensions", "pairing", "grants", "revoke", "integrations", "remote access"],
      },
      {
        slug: "raycast",
        title: "Raycast",
        description:
          "Search agent sessions, answer approvals and start new work without leaving the keyboard.",
        keywords: ["raycast", "launcher", "mac", "shortcuts"],
      },
      {
        slug: "even-g2",
        title: "Even Realities G2 glasses",
        description:
          "See what your agents are doing and answer them by voice, heads-up, with your hands free.",
        keywords: ["even g2", "glasses", "smart glasses", "voice", "tailscale"],
      },
      {
        slug: "remote-agents",
        title: "Remote agents",
        description:
          "Let Claude, Executor and other cloud agents start and follow agent sessions on your hosts through the Polaris Gateway.",
        keywords: [
          "remote agents",
          "polaris gateway",
          "claude connector",
          "executor",
          "mcp",
          "oauth",
          "cloud agent",
        ],
      },
      {
        slug: "sdk",
        title: "Build an extension",
        description:
          "Build an extension with the Polaris SDK, or use links to open sessions, workspaces and prefilled docs questions.",
        keywords: ["sdk", "@doellsoftware/polaris-sdk", "npm", "build", "typescript", "quickstart"],
      },
      {
        slug: "sdk-reference",
        title: "SDK reference",
        description:
          "The SDK's transports, feeds, commands, grants and errors, in the Promise and Effect APIs.",
        keywords: ["sdk", "api", "effect", "promise", "feeds", "commands", "reference"],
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
      {
        slug: "cli",
        title: "Polaris CLI reference",
        description:
          "Every command of the polaris program on a host: its flags, its output, its exit codes, and who may run it.",
        keywords: [
          "cli",
          "terminal",
          "shell",
          "polaris session start",
          "polaris install",
          "lease",
          "exit codes",
          "path",
        ],
      },
      {
        slug: "mcp-reference",
        title: "Polaris MCP tool reference",
        description:
          "Inputs, results, limits and errors for the Polaris MCP, plus the public Docs MCP Server and its versioned documentation.",
        keywords: ["mcp", "tools", "model context protocol", "requestId", "isError", "findings"],
      },
      {
        slug: "product-telemetry",
        title: "Product telemetry",
        description:
          "What Polaris measures, when reports are sent, how to turn telemetry off, what is never sent, and every metric in the schema.",
        keywords: [
          "telemetry",
          "privacy",
          "usage metrics",
          "diagnostics",
          "crash reports",
          "cpu profiles",
          "opt out",
          "do_not_track",
          "polaris_telemetry",
          "installation id",
          "retention",
          "stats",
          "cc by 4.0",
        ],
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
