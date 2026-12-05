/**
 * Evidence for the live Turn well (ENG-1139): a working Turn with a plan, one without, a working
 * Subagent as Output's tab draws it, and the same Turn at its end, through the real models.
 * `?theme=light` and `?density=calm|balanced|compact` switch the look.
 */
import "../../../styles.css";
import "../../../app/slots.tsx";
import { filePatch, SessionId, Subagent, SubagentId, TurnId, TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { completedItemView, type ItemView, liveItemView } from "../model/items.ts";
import { withLiveWell } from "../model/liveWell.ts";
import { groupItems } from "../model/runs.ts";
import { subagentCard } from "../model/subagents.ts";
import { EntryView, SubagentTranscript } from "./entries.tsx";

const I = TurnItem.cases;

const HUE = "claude";

const run = (id: string, command: string, output = "") =>
  I.CommandExecution.make({ id, command, cwd: "/r", output, exitCode: 0, status: "completed" });

const read = (id: string, path: string) =>
  I.ToolCall.make({
    id,
    name: "Read",
    kind: "read",
    input: { file_path: path },
    output: null,
    status: "completed",
  });

const BEFORE = '<body>\n  <main class="grid-2">\n    <p>Orchestrator</p>\n';

const AFTER =
  '<body>\n  <main class="variant" data-v="3">\n    <aside class="rail">…</aside>\n    <p>Orchestrator</p>\n';

const writing = I.FileChange.make({
  id: "edit",
  changes: [
    {
      path: "prototypes/orchestrator-layout/index.html",
      kind: "modify",
      patch: filePatch(BEFORE, AFTER),
    },
  ],
  status: "running",
});

const tests = I.CommandExecution.make({
  id: "tests",
  command: "bun test apps/desktop/src/renderer/features/session",
  cwd: "/r",
  output: "",
  exitCode: null,
  status: "running",
});

type StepStatus = "pending" | "in-progress" | "completed";

const STEPS = [
  "Move ENG-177 to In Progress",
  "Read the Orchestrator notes and mock data",
  "Write the four variants",
  "Publish the prototype as an artifact",
];

/** The plan as the agent rewrites it, with step `doing` in progress. */
const planAt = (doing: number) =>
  I.Plan.make({
    id: `plan${doing}`,
    steps: STEPS.map((text, n) => {
      const status: StepStatus = n < doing ? "completed" : n === doing ? "in-progress" : "pending";

      return { text, status, detail: n === 2 ? "variant 3 of 4" : null };
    }),
    explanation: null,
  });

const prose = I.AssistantMessage.make({
  id: "m0",
  text: "I'll build four structurally different variants from the same mock data, so you can flip between them with ← and →.",
});

const done = (items: ReadonlyArray<TurnItem>) => items.map(completedItemView);

const live = (item: TurnItem, output = "") => liveItemView(item.id, { item, text: "", output });

const planned: ReadonlyArray<ItemView> = [
  ...done([
    prose,
    planAt(1),
    read("r1", "docs/orchestrator.md"),
    read("r2", "docs/orchestrator-notes.md"),
    read("r4", "mock/sessions.json"),
    read("r5", "mock/hosts.json"),
    planAt(2),
  ]),
  live(writing),
];

const plain: ReadonlyArray<ItemView> = [
  ...done([
    prose,
    ...Array.from({ length: 12 }, (_, n) => run(`p${n}`, `bun run lint --filter=${n}`)),
    read("r3", "packages/ui/src/index.ts"),
  ]),
  live(tests, "✓ liveWell.test.ts (9)\n✓ runs.test.ts (41)\n✓ subagents.test.ts (12)\n"),
];

const entries = (items: ReadonlyArray<ItemView>, working: boolean) =>
  withLiveWell(groupItems(items), working);

const subagent = (status: "working" | "completed") =>
  subagentCard(
    {
      subagent: new Subagent({
        id: SubagentId.make("sa"),
        sessionId: SessionId.make("s1"),
        turnId: TurnId.make("t1"),
        parentItemId: null,
        title: "Run the session tests",
        agent: "Explore",
        model: null,
        status,
        startedAt: "2026-12-05T10:00:00.000Z",
        endedAt: status === "working" ? null : "2026-12-05T10:01:00.000Z",
        report: null,
      }),
      items: [
        read("s1", "apps/desktop/README.md"),
        run("s2", "ls src"),
        run("s3", "git status --short"),
      ],
      live: new Map([
        [
          "tests",
          { item: tests, text: "", output: "✓ liveWell.test.ts (9)\n✓ runs.test.ts (41)\n" },
        ],
      ]),
    },
    undefined
  );

const params = new URLSearchParams(location.search);

const light = params.get("theme") === "light";

const density = params.get("density") ?? "balanced";

document.documentElement.dataset.theme = light ? "light" : "dark";

document.documentElement.dataset.density = density;

const store = createStore<AppState>(() => ({ ...initialState, theme: light ? "light" : "dark" }));

const connection: Connection = {
  store,
  openSession: () => () => {},
  setDensity: (next) => store.setState({ density: next }),
  setAppearance: (patch) => store.setState(patch),
};

const ctx = { hue: HUE, onOpenDiff: () => {}, onOpenFile: () => {} };

const Section = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) => (
  <div className="flex flex-col gap-2">
    <div className="text-caption text-text-faint">{label}</div>
    {children}
  </div>
);

const Turn = ({
  items,
  working,
}: {
  readonly items: ReadonlyArray<ItemView>;
  readonly working: boolean;
}) => (
  <div className="flex flex-col gap-2 pl-[26px]">
    {entries(items, working).map((entry, n) => (
      <EntryView key={n} entry={entry} ctx={ctx} />
    ))}
  </div>
);

const root = document.getElementById("root");

if (root === null) throw new Error("no root");

createRoot(root).render(
  <AppProvider
    value={{
      connection,
      navigation: createNavigation({ app: store, storage: null }),
      commands: createCommandRegistry({ platform: "mac" }),
    }}
  >
    <TooltipProvider>
      <div
        className="bg-bg text-text-default flex w-[584px] flex-col gap-6 p-5"
        data-testid="evidence"
      >
        <Section label={`Transcript · working · plan · ${light ? "light" : "dark"} · ${density}`}>
          <Turn items={planned} working />
        </Section>
        <Section label="Transcript · working · no plan">
          <Turn items={plain} working />
        </Section>
        <Section label="Subagent tab · working">
          <div className="flex flex-col gap-1.5">
            <SubagentTranscript card={subagent("working")} ctx={ctx} taskClamp={false} />
          </div>
        </Section>
        <Section label="Transcript · Turn ended: the Tool Run line">
          <Turn items={plain.slice(0, -1)} working={false} />
        </Section>
      </div>
    </TooltipProvider>
  </AppProvider>
);
