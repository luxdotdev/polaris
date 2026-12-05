"use client";

/** Six example agent sessions, each a prompt and a reply that draws a visualization in the app window. */
import { SegmentedControl } from "@polaris/ui";
import { type ComponentType, useState } from "react";
import {
  AgentRow,
  ExpandedVisualization,
  Prompt,
  ReplyText,
  ToolRun,
  VisualizationCard,
} from "./app-transcript";
import { AppWindow, type WindowSession } from "./app-window";
import { BatchingSavings } from "./viz-chart";
import { CheckoutFlow } from "./viz-flow";
import { type PvMode, SharedStateProvider } from "./viz-kit";
import { ConstellationPlan } from "./viz-constellation";
import { MigrationOptions, RolloutPlan } from "./viz-plans";
import { CheckoutTraces } from "./viz-trace";

type ExampleId = "chart" | "diagram" | "comparison" | "plan" | "constellation" | "traces";

type Example = {
  readonly id: ExampleId;
  readonly tab: string;
  readonly session: string;
  readonly age: string;
  readonly prompt: string;
  readonly time: string;
  readonly run: string;
  readonly calls: readonly (readonly [string, string])[];
  readonly answer: readonly string[];
  readonly title: string;
  readonly Body: ComponentType<{ readonly mode: PvMode }>;
};

const EXAMPLES: readonly Example[] = [
  {
    id: "chart",
    tab: "Chart",
    session: "Batch the queue writes",
    age: "12m",
    prompt: "How much would batching the queue writes save us?",
    time: "10:42",
    run: "Read 3 files, ran a command",
    calls: [
      ["Read", "src/queue/worker.ts"],
      ["Read", "src/queue/flush.ts"],
      ["Read", "infra/db/pricing.md"],
      ["Ran", "bun run stats:writes --last 7d"],
    ],
    answer: [
      "At your current 1,200 jobs a minute, batches of 50 cut writes from 1,200 to 60 a minute. The write bill drops from $64.80 to $3.24 a month.",
      "A job waits at most one second for its batch. Move the slider to see the saving at other rates.",
    ],
    title: "Write cost with and without batching",
    Body: BatchingSavings,
  },
  {
    id: "diagram",
    tab: "Diagram",
    session: "Explain the checkout flow",
    age: "38m",
    prompt: "Walk me through how a checkout request moves through the services now.",
    time: "10:16",
    run: "Read 5 files",
    calls: [
      ["Read", "services/orders/src/checkout.ts"],
      ["Read", "services/orders/src/queue.ts"],
      ["Read", "services/payments/src/worker.ts"],
      ["Read", "services/gateway/routes.yaml"],
      ["Read", "web/src/checkout/pay.ts"],
    ],
    answer: [
      "The orders service no longer waits for the card charge. It saves the order, puts a payment job on the new queue and answers 202 at once.",
      "The payments worker takes the job, charges the card and writes the result. Select a service to see what it does.",
    ],
    title: "Checkout request, before and after",
    Body: CheckoutFlow,
  },
  {
    id: "comparison",
    tab: "Comparison",
    session: "Plan the sessions migration",
    age: "1h",
    prompt: "Which way should we migrate the sessions table to the new schema?",
    time: "09:51",
    run: "Ran 2 commands, read a file",
    calls: [
      ["Ran", "psql -c 'select count(*) from sessions'"],
      ["Ran", "psql -c '\\d+ sessions'"],
      ["Read", "db/migrations/README.md"],
    ],
    answer: [
      "Use expand and contract. Writes never stop, and you can roll back at every step.",
      "Copy and swap finishes sooner but locks writes for 2 seconds at the swap. Altering in place locks the table for minutes at 40 million rows.",
    ],
    title: "Three ways to migrate the sessions table",
    Body: MigrationOptions,
  },
  {
    id: "plan",
    tab: "Plan",
    session: "Roll out queue batching",
    age: "2h",
    prompt: "What's the rollout plan for queue batching, and where are we?",
    time: "09:03",
    run: "Read 2 files",
    calls: [
      ["Read", "docs/rollouts/queue-batching.md"],
      ["Read", "infra/flags/queue.yaml"],
    ],
    answer: [
      "Six steps over about a week. Steps 1 and 2 are done: batching runs on 5% of workers, and their writes fell 95%.",
      "Next, watch p95 write latency for 24 hours. If it rises more than 20 ms, turn the flag off.",
    ],
    title: "Queue batching rollout",
    Body: RolloutPlan,
  },
  {
    id: "constellation",
    tab: "Constellation",
    session: "Add billing settings",
    age: "5m",
    prompt:
      "Plan billing settings as a constellation. Show me the task graph before you start anything.",
    time: "10:51",
    run: "Read 6 files",
    calls: [
      ["Read", "db/schema/accounts.ts"],
      ["Read", "api/src/routes/index.ts"],
      ["Read", "web/src/settings/SettingsTabs.tsx"],
      ["Read", "api/src/stripe/client.ts"],
      ["Read", "e2e/README.md"],
      ["Read", "package.json"],
    ],
    answer: [
      "Six tasks and a gate. The schema and the fixtures start first. The API, the settings page and the webhooks all wait on the schema, so they run side by side.",
      "Nothing runs yet. Select a task to read its brief, then tell me what to change, or say go and I'll start the constellation.",
    ],
    title: "Billing settings: the planned task graph",
    Body: ConstellationPlan,
  },
  {
    id: "traces",
    tab: "Traces",
    session: "Why is checkout slow?",
    age: "1m",
    prompt: "Checkout got slow after the 14:30 deploy. Can you find out why from the traces?",
    time: "15:02",
    run: "Read 2,942 traces, read a file",
    calls: [
      ["Traces", "trace_stats POST /checkout 14:00–15:00"],
      ["Traces", "trace_compare before and after e40c7f2"],
      ["Traces", "trace 9a07…31d4"],
      ["Read", "src/loyalty/points.ts"],
    ],
    answer: [
      "The deploy made checkout's p95 jump from 177 ms to 976 ms. The new loyalty-points lookup runs one query per cart item, one after another, where the old code ran one query for the whole cart.",
      "The slowest requests are the big carts: a 12-item cart waits for 12 queries of about 66 ms each. Batching them back into one query should bring p95 under 200 ms.",
    ],
    title: "POST /checkout around the 14:30 deploy",
    Body: CheckoutTraces,
  },
];

const OTHER: WindowSession = {
  id: "login",
  title: "Fix the flaky login test",
  harness: "codex",
  state: "working",
  age: "4m",
};

const SESSIONS: readonly WindowSession[] = [
  OTHER,
  ...EXAMPLES.map((example) => ({
    id: example.id,
    title: example.session,
    harness: "claude" as const,
    state: "idle" as const,
    age: example.age,
  })),
];

const isExample = (id: string): id is ExampleId => EXAMPLES.some((example) => example.id === id);

function Conversation({
  example,
  onExpand,
}: {
  readonly example: Example;
  readonly onExpand: () => void;
}) {
  const { Body } = example;

  return (
    <>
      <Prompt text={example.prompt} meta={`Opus 5.5 · ${example.time}`} />
      <AgentRow harness="claude" lead>
        <ToolRun summary={example.run} calls={example.calls} />
      </AgentRow>
      <AgentRow harness="claude">
        <ReplyText>
          {example.answer.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </ReplyText>
      </AgentRow>
      <AgentRow harness="claude">
        <VisualizationCard title={example.title} onExpand={onExpand}>
          <Body mode="inline" />
        </VisualizationCard>
      </AgentRow>
    </>
  );
}

/** The Desktop App with an agent session open: pick an example to see its prompt, reply and visualization. */
export function VisualizationTour() {
  const [id, setId] = useState<ExampleId>("chart");
  const [expanded, setExpanded] = useState(false);
  const example = EXAMPLES.find((item) => item.id === id) ?? EXAMPLES[0];

  if (example === undefined) return null;
  const { Body } = example;

  const pick = (next: string) => {
    if (!isExample(next)) return;
    setId(next);
    setExpanded(false);
  };

  return (
    <SharedStateProvider>
      <div className="not-prose mt-8" data-figure="visualization-tour">
        <div className="-mb-4 flex justify-center overflow-x-auto">
          <SegmentedControl<ExampleId>
            aria-label="Example"
            pill
            value={id}
            onValueChange={pick}
            options={EXAMPLES.map((item) => ({ value: item.id, label: item.tab }))}
          />
        </div>
        <AppWindow
          label="The Polaris Desktop App: an agent answers a question and draws a visualization in the conversation"
          host="devbox"
          workspace="api"
          workspaces={["api", "web", "infra"]}
          sessions={SESSIONS}
          selected={id}
          onSelect={pick}
          session={{
            title: example.session,
            harness: "claude",
            state: "Idle · turn 1",
            branch: "main",
          }}
          overlay={
            expanded ? (
              <ExpandedVisualization
                title={example.title}
                where={`${example.session} · turn 1`}
                onClose={() => setExpanded(false)}
              >
                <Body mode="expanded" />
              </ExpandedVisualization>
            ) : null
          }
          caption="Move a slider, switch the tabs, select a service or a task, or move along the latency chart. Expand opens the visualization over the window, and esc closes it."
        >
          <Conversation key={id} example={example} onExpand={() => setExpanded(true)} />
        </AppWindow>
      </div>
    </SharedStateProvider>
  );
}
