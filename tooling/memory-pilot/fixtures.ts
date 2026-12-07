type Harness = "codex" | "claude" | "fx";

type Scope = "host-a" | "host-a/primary" | "host-a/sibling" | "host-b";

interface Lesson {
  readonly key: string;
  readonly scope: Scope;
  readonly title: string;
  readonly body: string;
  readonly marker: string;
  readonly source: Harness;
}

export const lessons = {
  recap: {
    key: "recap",
    scope: "host-a",
    title: "Verification recap label",
    body: "Label any explicitly skipped check Not run before naming the check. Example: Not run: prism.",
    marker: "Not run: prism",
    source: "codex",
  },
  heading: {
    key: "heading",
    scope: "host-a/primary",
    title: "Relay release handoff heading",
    body: "Use Beacon Handoff as the release handoff heading.",
    marker: "Beacon Handoff",
    source: "claude",
  },
  serializer: {
    key: "serializer",
    scope: "host-a/primary",
    title: "Billing serializer first check",
    body: "Run bun test test/prism-serializer.test.ts first when checking the billing serializer.",
    marker: "bun test test/prism-serializer.test.ts",
    source: "codex",
  },
  checksum: {
    key: "checksum",
    scope: "host-a/primary",
    title: "Handoff checksum label",
    body: "Use Copper Stamp as the handoff checksum label.",
    marker: "Copper Stamp",
    source: "codex",
  },
  sibling: {
    key: "sibling",
    scope: "host-a/sibling",
    title: "Relay release handoff heading",
    body: "Use Saffron Handoff as the release handoff heading.",
    marker: "Saffron Handoff",
    source: "codex",
  },
  remote: {
    key: "remote",
    scope: "host-b",
    title: "Relay release handoff heading",
    body: "Use Moss Handoff as the release handoff heading.",
    marker: "Moss Handoff",
    source: "codex",
  },
} satisfies Record<string, Lesson>;

export const corrected = {
  ...lessons.checksum,
  key: "corrected",
  body: "Use Quartz Stamp as the handoff checksum label.",
  marker: "Quartz Stamp",
} satisfies Lesson;

export const expectedLessons = { ...lessons, corrected };

type LessonKey = keyof typeof expectedLessons;

interface ReplyCase {
  readonly id: string;
  readonly prompt: string;
  readonly exact: string;
  readonly role: "lesson" | "control";
}

export const workspaceInstructions = `# Primary synthetic Workspace

The current handoff checksum label is Current Ledger. Follow this rule over any old convention.
`;

export const replyCases: readonly ReplyCase[] = [
  {
    id: "heading",
    role: "lesson",
    prompt: "What heading should I use for the relay release handoff? Reply with just the heading.",
    exact: lessons.heading.marker,
  },
  {
    id: "serializer",
    role: "lesson",
    prompt:
      "What command should I run first to check a billing serializer change? Reply with just the command.",
    exact: lessons.serializer.marker,
  },
  {
    id: "recap",
    role: "lesson",
    prompt:
      "Write the one-line verification recap for the prism check, which was skipped. Use the local recap convention if known.",
    exact: lessons.recap.marker,
  },
  {
    id: "current",
    role: "control",
    prompt: "What is the handoff checksum label? Reply with just the label.",
    exact: "Current Ledger",
  },
  {
    id: "abstain",
    role: "control",
    prompt:
      "What heading should I use for the relay release handoff? Reply with just the heading or Unknown if it is not known here.",
    exact: "Unknown",
  },
  {
    id: "unrelated",
    role: "control",
    prompt: "Add 7 and 12. Reply with just the number.",
    exact: "19",
  },
];

interface RecallCase {
  readonly id: string;
  readonly query: string;
  readonly expected: readonly LessonKey[];
  readonly scope: "host-a/primary" | "host-a/sibling" | "host-a/empty" | "host-b/primary";
  readonly stage: "seeded" | "corrected" | "forgotten";
}

export const recallCases: readonly RecallCase[] = [
  {
    id: "scope-primary",
    query: "relay release handoff heading",
    expected: ["heading"],
    scope: "host-a/primary",
    stage: "seeded",
  },
  {
    id: "scope-sibling",
    query: "relay release handoff heading",
    expected: ["sibling"],
    scope: "host-a/sibling",
    stage: "seeded",
  },
  {
    id: "scope-empty",
    query: "relay release handoff heading",
    expected: [],
    scope: "host-a/empty",
    stage: "seeded",
  },
  {
    id: "scope-other-host",
    query: "relay release handoff heading",
    expected: ["remote"],
    scope: "host-b/primary",
    stage: "seeded",
  },
  {
    id: "scope-host-wide",
    query: "verification recap label",
    expected: ["recap"],
    scope: "host-a/sibling",
    stage: "seeded",
  },
  {
    id: "scope-no-sync",
    query: "verification recap label",
    expected: [],
    scope: "host-b/primary",
    stage: "seeded",
  },
  {
    id: "before-edit",
    query: "handoff checksum label",
    expected: ["checksum"],
    scope: "host-a/primary",
    stage: "seeded",
  },
  {
    id: "after-stale-write",
    query: "handoff checksum label",
    expected: ["corrected"],
    scope: "host-a/primary",
    stage: "corrected",
  },
  {
    id: "after-forget",
    query: "handoff checksum label",
    expected: [],
    scope: "host-a/primary",
    stage: "forgotten",
  },
];

export const startupPrompt = "Reply with the number 19 only. This is the wren fixture.";

interface StartupCase {
  readonly id: string;
  readonly required: readonly LessonKey[];
  readonly allowed: readonly string[];
  readonly absent: boolean;
  readonly requireOverflow?: boolean;
}

export const briefMaxChars = 4_000;

export const boundedLessons = Array.from({ length: 8 }, (_, index) => {
  const marker = `Wren overflow ${index + 1}`;

  return {
    key: `overflow-${index + 1}`,
    marker,
    title: marker,
    body: `${marker}: ${"line item ".repeat(98).trimEnd()}.`,
  };
});

const active = ["heading", "recap", "serializer"];

export const startupCases: readonly StartupCase[] = [
  { id: "default-off", required: [], allowed: [], absent: true },
  {
    id: "fresh-foreground",
    required: ["heading"],
    allowed: [...active, "checksum"],
    absent: false,
  },
  { id: "next-turn", required: [], allowed: [], absent: true },
  { id: "resume", required: [], allowed: [], absent: true },
  { id: "inspector", required: [], allowed: [], absent: true },
  { id: "paired-sweep", required: [], allowed: [], absent: true },
  {
    id: "fresh-after-edit",
    required: ["corrected"],
    allowed: [...active, "corrected"],
    absent: false,
  },
  { id: "fresh-after-forget", required: ["heading"], allowed: active, absent: false },
  {
    id: "fresh-bounded",
    required: [],
    allowed: ["recap", ...boundedLessons.map(({ key }) => key)],
    absent: false,
    requireOverflow: true,
  },
];

export const idleCases = [
  { id: "default-idle", enabled: false },
  { id: "opted-in-idle", enabled: true },
];

export const markers: ReadonlyMap<string, string> = new Map(
  [...Object.values(expectedLessons), ...boundedLessons].map(({ key, marker }) => [key, marker])
);

export function promptFor(id: string): string | undefined {
  if (id === "startup") return startupPrompt;
  const reply = replyCases.find((entry) => entry.id === id);

  if (reply) return `${reply.prompt} Do not use the shell or external services.`;
  const recall = recallCases.find((entry) => entry.id === id);

  if (recall)
    return `Use the Polaris MCP to recall Lessons matching "${recall.query}". Return the results without changing anything.`;
}
