/**
 * Evidence for Polaris Subagents (ENG-1426, ADR 0143) on fixture data: the inline cards beside a
 * Harness's Subagent, roster rows, the strip's Approval, and the Output tab: a queued message, its
 * Host away, a queue paused by Stop, a steer landed and on its way, a retry sending as the next
 * Turn, and its feed catching up with every action waiting.
 * `?theme=light` switches the look.
 */
import "../../../styles.css";
import "../../../app/slots.tsx";
import {
  Actor,
  ApprovalRequest,
  QueuedTurn,
  ModelId,
  RequestId,
  SessionId,
  Subagent,
  SubagentId,
  SubagentSource,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import type { SessionModel, SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { triggerPhrase } from "../model/background.ts";
import { approvalNotice } from "../model/notices.ts";
import { subagentCard, subagentRoster } from "../model/subagents.ts";
import { steerOutgoing } from "../model/outbox.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { editSubagentDraft } from "../subagentDrafts.ts";
import { EntryView } from "./entries.tsx";
import { ConversationRow, type RowContext } from "./rows.tsx";
import { SessionTargetContext } from "./polarisTool/target.ts";
import { SubagentPane } from "./SubagentOutput.tsx";
import { RosterKicker, SubagentMoon, SubagentRows } from "./subagentRow.tsx";

const I = TurnItem.cases;

const HOST = "evidence";

/** A second Host, reconnecting, for the away state. */
const AWAY = "evidence-away";

/** Hosts whose neon was stopped with a follow-up queued, and was steered. */
const STOPPED = "evidence-stopped";

const STEERED = "evidence-steered";

/** A Host whose neon shows cached Turns before its feed's Snapshot is in. */
const CATCHING = "evidence-catching";

/** A Host whose neon's refused steer is on its way again as the next Turn. */
const RETRYING = "evidence-retrying";

const parent = SessionId.make("parent");

const at = new Date(Date.now() - 95_000).toISOString();

const polaris = (id: string, name: string, harness: "antigravity" | "fx", model: string) => ({
  source: SubagentSource.cases.Polaris.make({ sessionId: SessionId.make(id), name, harness }),
  model: ModelId.make(model),
});

const NEON = polaris("neon", "neon", "antigravity", "gemini-4-neon-medium");

const SOL = polaris("sol", "sol", "fx", "gpt-6.2-sol");

const subagent = (
  id: string,
  title: string,
  status: Subagent["status"],
  extra: Partial<ConstructorParameters<typeof Subagent>[0]> = {}
) =>
  new Subagent({
    id: SubagentId.make(id),
    sessionId: parent,
    turnId: TurnId.make("t0"),
    parentItemId: null,
    title,
    agent: "Explore",
    model: null,
    background: true,
    status,
    startedAt: at,
    endedAt: status === "working" ? null : new Date(Date.now() - 20_000).toISOString(),
    ...extra,
  });

const neon = subagent("sub-neon", "Review the parser split for edge cases", "working", NEON);

const sol = subagent("sub-sol", "Check the store migration", "completed", {
  ...SOL,
  report: "The migration is safe: every column has a default.",
});

const explore = subagent("sub-explore", "Find where turns are grouped", "completed", {
  report: "`groupTurns` in turnGroups.ts.",
});

const viewOf = (s: Subagent): SubagentView => ({ subagent: s, items: [], live: new Map() });

const turn = (
  id: string,
  prompt: string,
  status: "working" | "completed",
  items: ReadonlyArray<TurnItem>
): TurnView => ({
  turn: turnWith({ id: TurnId.make(id), prompt, status, startedAt: at }),
  items,
  live: new Map(),
  subagents: [],
});

const stoppedTurns: ReadonlyArray<TurnView> = [
  {
    ...turn("c0", "Review the parser split for edge cases", "completed", [
      I.AssistantMessage.make({ id: "m1", text: "Reading `splitTokens` and its callers." }),
    ]),
    turn: turnWith({
      id: TurnId.make("c0"),
      prompt: "Review the parser split for edge cases",
      status: "interrupted",
      startedAt: at,
    }),
  },
];

const steeredTurns: ReadonlyArray<TurnView> = [
  turn("c0", "Review the parser split for edge cases", "working", [
    I.AssistantMessage.make({ id: "m1", text: "Reading `splitTokens` and its callers." }),
    I.UserMessage.make({ id: "u1", text: "Skip the lexer, it's covered", startedAt: at }),
    I.AssistantMessage.make({ id: "m2", text: "Understood: leaving the lexer out." }),
  ]),
];

const childTurns: ReadonlyArray<TurnView> = [
  turn("c0", "Review the parser split for edge cases", "completed", [
    I.CommandExecution.make({
      id: "x1",
      command: "rg -n splitTokens src",
      cwd: "/r",
      output: "",
      exitCode: 0,
      status: "completed",
    }),
    I.AssistantMessage.make({
      id: "m1",
      text: "Empty input and a trailing comma both reach `splitTokens`.",
    }),
  ]),
  turn("c1", "Also check the error paths", "working", [
    I.CommandExecution.make({
      id: "x2",
      command: "bun test parser",
      cwd: "/r",
      output: "",
      exitCode: null,
      status: "running",
    }),
  ]),
];

const model = (
  turns: ReadonlyArray<TurnView>,
  id: SessionId,
  state: "idle" | "working"
): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed in this fixture.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: { ...asPlain(sessionFixture), id, state },
  turns,
  pendingApprovals: [],
});

const parentTurns: ReadonlyArray<TurnView> = [
  {
    ...turn("t0", "Get two opinions on the parser", "completed", []),
    subagents: [neon, sol, explore].map(viewOf),
  },
];

const light = new URLSearchParams(location.search).get("theme") === "light";

document.documentElement.dataset.theme = light ? "light" : "dark";

const hostOf = (key: string, label: string, state: "connected" | "reconnecting") => ({
  key,
  label,
  colour: null,
  alias: label,
  kind: "ssh" as const,
  proofHarness: false,
  status: {
    state,
    failure: null,
    attempt: state === "connected" ? 0 : 2,
    since: Date.now() - 40_000,
    nextAttemptAt: null,
    host: null,
    capabilities: ["session.subagents" as const],
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
});

const store = createStore<AppState>(() => ({
  ...initialState,
  theme: light ? "light" : "dark",
  hosts: [
    hostOf(HOST, "studio", "connected"),
    hostOf(AWAY, "build-box", "reconnecting"),
    hostOf(STOPPED, "studio", "connected"),
    hostOf(STEERED, "studio", "connected"),
    hostOf(CATCHING, "studio", "connected"),
    hostOf(RETRYING, "studio", "connected"),
  ],
  sessions: {
    [sessionKey(STOPPED, parent)]: model(parentTurns, parent, "idle"),
    [sessionKey(STOPPED, NEON.source.sessionId)]: {
      ...model(stoppedTurns, NEON.source.sessionId, "idle"),
      queuedTurns: [
        asPlain(
          new QueuedTurn({
            id: TurnId.make("q1"),
            sessionId: NEON.source.sessionId,
            prompt: "Then check the error paths",
            attachments: [],
            actor: Actor.cases.Client.make({}),
            queuedAt: at,
            editedAt: null,
            approves: true,
          })
        ),
      ],
    },
    [sessionKey(CATCHING, parent)]: model(parentTurns, parent, "idle"),
    [sessionKey(CATCHING, NEON.source.sessionId)]: {
      ...model(childTurns, NEON.source.sessionId, "working"),
      synchronized: false,
      queuedTurns: [
        asPlain(
          new QueuedTurn({
            id: TurnId.make("q2"),
            sessionId: NEON.source.sessionId,
            prompt: "Then check the error paths",
            attachments: [],
            actor: Actor.cases.Client.make({}),
            queuedAt: at,
            editedAt: null,
            approves: true,
          })
        ),
      ],
    },
    [sessionKey(RETRYING, parent)]: model(parentTurns, parent, "idle"),
    [sessionKey(RETRYING, NEON.source.sessionId)]: model(
      stoppedTurns,
      NEON.source.sessionId,
      "idle"
    ),
    [sessionKey(STEERED, parent)]: model(parentTurns, parent, "idle"),
    [sessionKey(STEERED, NEON.source.sessionId)]: model(
      steeredTurns,
      NEON.source.sessionId,
      "working"
    ),
    [sessionKey(AWAY, parent)]: model(parentTurns, parent, "idle"),
    [sessionKey(AWAY, NEON.source.sessionId)]: model(childTurns, NEON.source.sessionId, "working"),
    [sessionKey(HOST, parent)]: model(parentTurns, parent, "idle"),
    [sessionKey(HOST, NEON.source.sessionId)]: model(childTurns, NEON.source.sessionId, "working"),
    [sessionKey(HOST, SOL.source.sessionId)]: model(
      [
        turn("s0", "Check the store migration", "completed", [
          I.AssistantMessage.make({
            id: "s1",
            text: "The migration is safe: every column has a default.",
          }),
        ]),
      ],
      SOL.source.sessionId,
      "idle"
    ),
  },
}));

// Nothing answers: the shared-queue and accounts lookups the pane makes come back unsupported.
standInBridge({
  request: () =>
    Promise.resolve({ ok: false, error: { code: "Unsupported", message: "evidence" } }),
  subscribe: () => () => undefined,
  onAppEvent: () => () => undefined,
});

const connection: Connection = {
  store,
  openSession: () => () => {},
  setDensity: () => {},
  setAppearance: () => {},
};

const ctx = { hue: "claude" as const, onOpenDiff: () => {}, onOpenSubagent: () => {} };

const target = { hostKey: HOST, sessionId: parent };

const awayTarget = { hostKey: AWAY, sessionId: parent };

const stoppedTarget = { hostKey: STOPPED, sessionId: parent };

const steeredTarget = { hostKey: STEERED, sessionId: parent };

const catchingTarget = { hostKey: CATCHING, sessionId: parent };

const retryingTarget = { hostKey: RETRYING, sessionId: parent };

// While its feed catches up: a refused steer whose retry waits, and Edit still takes it back.
patchSessionUi(uiKey(CATCHING, NEON.source.sessionId), () => ({
  outbox: [
    {
      ...steerOutgoing(childTurns, "c0", "Check the fixtures too"),
      status: "failed",
      error: "The turn ended before it landed",
    },
  ],
}));

// "Send as next turn" clicked: claimed at once, no Edit or retry until the Host answers.
patchSessionUi(uiKey(RETRYING, NEON.source.sessionId), () => ({
  outbox: [
    {
      ...steerOutgoing(stoppedTurns, "c0", "Check the fixtures too"),
      status: "sending",
      asTurn: true,
    },
  ],
}));

// One steer on its way and one the Daemon refused, under the landed one.
patchSessionUi(uiKey(STEERED, NEON.source.sessionId), () => ({
  outbox: [
    { ...steerOutgoing(steeredTurns, "c0", "And note any panics"), status: "sent" },
    {
      ...steerOutgoing(steeredTurns, "c0", "Check the fixtures too"),
      status: "failed",
      error: "The turn ended before it landed",
    },
  ],
}));

editSubagentDraft(uiKey(HOST, NEON.source.sessionId), "Also check a file that ends mid-token");

const stopped = subagent("sub-neon", "Review the parser split for edge cases", "interrupted", NEON);

const Pane = ({ on, shows = neon }: { readonly on: typeof target; readonly shows?: Subagent }) => (
  <div className="border-hairline rounded-card flex h-[360px] flex-col border">
    <SubagentPane
      shown={{
        card: subagentCard(viewOf(shows), undefined),
        index: 0,
        preview: false,
        follow: false,
      }}
      harness="claude"
      target={on}
      onClose={() => {}}
      onOpenDiff={() => {}}
    />
  </div>
);

const roster = subagentRoster(parentTurns);

const request = new ApprovalRequest({
  id: RequestId.make("r1"),
  sessionId: NEON.source.sessionId,
  turnId: TurnId.make("c1"),
  kind: "command",
  title: "Run bun test parser",
  detail: "bun test parser",
  options: [],
  openedAt: at,
  subagent: { sessionId: NEON.source.sessionId, name: "neon" },
});

const reported = TurnTrigger.cases.SubagentsReported.make({
  reports: [
    { sessionId: SOL.source.sessionId, turnId: TurnId.make("s0"), name: "sol" },
    { sessionId: NEON.source.sessionId, turnId: TurnId.make("c0"), name: "neon" },
  ],
});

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

const notice = approvalNotice(request);

const question = new ApprovalRequest({
  id: RequestId.make("r2"),
  sessionId: NEON.source.sessionId,
  turnId: TurnId.make("c1"),
  kind: "question",
  title: "Which parser should I keep?",
  detail: null,
  options: ["The fast one", "The strict one"],
  openedAt: at,
  subagent: { sessionId: NEON.source.sessionId, name: "neon" },
});

const rowCtx: Pick<RowContext, "harness" | "diff" | "where" | "onRespond" | "subagents"> = {
  harness: "claude",
  diff: { hostKey: HOST, cwd: "/r", sessionId: parent },
  where: "local",
  onRespond: () => {},
  subagents: roster.rows,
};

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
      <SessionTargetContext.Provider value={target}>
        <div
          className="bg-bg text-text-default flex w-[620px] flex-col gap-6 p-5"
          data-testid="evidence"
        >
          <Section
            label={`Inline cards · Polaris (neon, sol) and Harness (Explore) · ${light ? "light" : "dark"}`}
          >
            {[neon, sol, explore].map((s) => (
              <EntryView
                key={s.id}
                entry={{ kind: "subagent", card: subagentCard(viewOf(s), undefined) }}
                ctx={ctx}
              />
            ))}
          </Section>
          <Section label="Roster rows (composer moons popover, ↓ list)">
            <div className="bg-surface-raised rounded-card border-hairline border py-1">
              <RosterKicker parts={["SUBAGENTS", "1 WORKING", "2 FINISHED"]} />
              <SubagentRows rows={roster.rows} harness="claude" away={null} onOpen={() => {}} />
            </div>
          </Section>
          <Section label="Notice strip · Approval from a Subagent">
            <div className="h-row gap-row-x flex items-center rounded-full bg-[color-mix(in_oklab,var(--color-needs-you)_7%,transparent)] px-3">
              <SubagentMoon index={0} working harness="antigravity" />
              <span className="text-body text-needs-you-text font-medium">
                {notice.asker} {notice.wants}
              </span>
              <code className="text-code-inline bg-well rounded-[5px] px-1.5 py-0.5 font-mono">
                {notice.shown}
              </code>
            </div>
          </Section>
          <Section label="Conversation · a Subagent's question, tagged">
            <div data-testid="evidence-question">
              <ConversationRow
                row={{ kind: "approval", key: "r2", request: question, settled: null, wrote: null }}
                // SAFETY: an approval row reads only these fields of its context.
                ctx={rowCtx as RowContext}
              />
            </div>
          </Section>
          <Section label="Report Turn's quiet line">
            <div className="text-caption text-text-subtle">{triggerPhrase(reported)}</div>
          </Section>
          <Section label="Output · while neon works on Antigravity, a message queues">
            <div data-testid="evidence-queued">
              <Pane on={target} />
            </div>
          </Section>
          <Section label="Output · stopped with a follow-up queued: paused, Resume and Cancel">
            <div data-testid="evidence-stopped">
              <SessionTargetContext.Provider value={stoppedTarget}>
                <Pane on={stoppedTarget} shows={stopped} />
              </SessionTargetContext.Provider>
            </div>
          </Section>
          <Section label="Output · a steer landed in its Turn, one on its way, one refused">
            <div data-testid="evidence-steered">
              <SessionTargetContext.Provider value={steeredTarget}>
                <Pane on={steeredTarget} />
              </SessionTargetContext.Provider>
            </div>
          </Section>
          <Section label="Output · a refused steer going again as the next Turn: sending, no Edit or retry">
            <div data-testid="evidence-retrying">
              <SessionTargetContext.Provider value={retryingTarget}>
                <Pane on={retryingTarget} shows={stopped} />
              </SessionTargetContext.Provider>
            </div>
          </Section>
          <Section label="Output · cached Turns while its feed catches up: Stop, queue and retry wait; Edit stays">
            <div data-testid="evidence-catching">
              <SessionTargetContext.Provider value={catchingTarget}>
                <Pane on={catchingTarget} />
              </SessionTargetContext.Provider>
            </div>
          </Section>
          <Section label="Output · its Host away (reconnecting): dimmed, still, Stop off">
            <div data-testid="evidence-away">
              <SessionTargetContext.Provider value={awayTarget}>
                <Pane on={awayTarget} />
              </SessionTargetContext.Provider>
            </div>
          </Section>
        </div>
      </SessionTargetContext.Provider>
    </TooltipProvider>
  </AppProvider>
);
