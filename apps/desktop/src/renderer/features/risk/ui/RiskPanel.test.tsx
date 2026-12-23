import "../../../test/dom.testing.ts";
import {
  AgentSession,
  LineRange,
  RiskFinding,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import type { ReviewSlotProps } from "../../review/index.ts";
import { subjectKey } from "../../review/index.ts";
import { type Ask, askStore } from "../data/actions.ts";
import { type RiskState, riskStore } from "../data/riskStore.ts";
import { setAskAbout, setChatting, useChatting } from "../data/ui.ts";
import { pullSummary } from "../preview/fixtures.ts";
import { MISSING_ANSWER } from "../model/answer.ts";
import { AskReviewer } from "./AskReviewer.tsx";
import { RiskColumnSlot } from "./RiskColumn.tsx";
import { RiskFooterSlot } from "./RiskFooter.tsx";

const HOST = "local";

const props: ReviewSlotProps = {
  subject: { kind: "session", hostKey: HOST, sessionId: SessionId.make("s-author") },
  checkout: null,
};

const KEY = subjectKey(props.subject);

const finding = (id: string) =>
  new RiskFinding({
    id: RiskFindingId.make(id),
    identity: id,
    source: "agent",
    ruleId: null,
    path: "src/serve.ts",
    lines: new LineRange({ start: 1, end: 2, side: "new" }),
    severity: "high",
    confidence: 0.9,
    title: `Finding ${id}`,
    reason: "",
    suggestion: null,
    status: "open",
    resolution: null,
  });

const first = pullSummary([]);

const second = { ...pullSummary([]), id: RiskSummaryId.make("rs-89") };

const sent = (id: string, turnId: string): Ask => ({
  id,
  question: "Why?",
  findingId: null,
  state: { kind: "sent", sessionId: SessionId.make("s-reviewer"), turnId: TurnId.make(turnId) },
});

let bridge: FakeBridge;

const REFUSED: ReadonlySet<string> = new Set(["harness.models"]);

beforeEach(() => {
  bridge = installFakeBridge();

  // CI runs the renderer in one process: no request may resolve as ok with null.
  bridge.refuse("harness.models", { code: "Unknown", message: "not here" });
});

afterEach(() => {
  expect(bridge.methods().filter((m) => !REFUSED.has(m))).toEqual([]);
  cleanup();
  standInBridge(null);
  riskStore.setState({}, true);
  askStore.setState({}, true);
  setChatting(KEY, false);
  setAskAbout(KEY, null);
});

const mount = (node: ReactNode, hosts: ReadonlyArray<HostView>, app?: Partial<AppState>) => {
  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: [...hosts],
    ...app,
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const value = {
    connection,
    navigation: createNavigation({ app: store, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  const wrap = (child: ReactNode) => (
    <AppProvider value={value}>
      <TooltipProvider>{child}</TooltipProvider>
    </AppProvider>
  );

  const view = render(wrap(node));

  return { rerender: (child: ReactNode) => view.rerender(wrap(child)) };
};

const capable = (yes: boolean): HostView => {
  const base = hostView(HOST);

  return {
    ...base,
    status: { ...base.status, capabilities: yes ? ["review.risk-summary"] : [] },
  };
};

const setRisk = (state: RiskState) => act(() => riskStore.setState({ [KEY]: state }));

const Panel = () => (
  <>
    <RiskColumnSlot {...props} />
    <RiskFooterSlot {...props} />
  </>
);

test.each<[string, RiskState]>([
  ["a failed start", { kind: "failed", message: "no reviewer" }],
  ["a wait", { kind: "waiting" }],
])("on an old daemon, %s says only that it needs a newer one", (_, state) => {
  setRisk(state);
  mount(<Panel />, [capable(false)]);

  expect(screen.getByTestId("risk-outdated").textContent).toContain("need a newer daemon");
  expect(screen.queryByText(/Couldn’t start/)).toBeNull();
  expect(screen.queryByTestId("risk-rerun")).toBeNull();
  expect(screen.getByTestId("risk-caption").textContent).toBe("Needs a newer daemon");
});

test("an Agent Session's summary waits on a finished Turn, not a checkout", () => {
  mount(<Panel />, [capable(true)]);

  expect(screen.getByTestId("risk-caption").textContent).toBe("Runs once a turn finishes");
});

test("a new summary, or one that left ready, closes the conversation for good", async () => {
  act(() => askStore.setState({ [first.id]: [sent("a1", "t-1")] }));
  setRisk({ kind: "ready", hostKey: HOST, summary: first });
  act(() => setChatting(KEY, true));

  const Probe = () => <span data-testid="chatting-flag">{String(useChatting(KEY))}</span>;

  mount(
    <>
      <Panel />
      <Probe />
    </>,
    [capable(true)]
  );
  // The footer's model list is refused; let that settle inside act.
  await act(async () => undefined);
  expect(screen.getByTestId("risk-chat-header")).toBeTruthy();

  // A new head ran: its summary has no conversation, so its findings show.
  setRisk({ kind: "ready", hostKey: HOST, summary: second });
  expect(screen.queryByTestId("risk-chat-header")).toBeNull();
  expect(screen.getByTestId("risk-findings")).toBeTruthy();
  expect(screen.getByTestId("chatting-flag").textContent).toBe("false");

  // The first summary again (a rerun answered from the cache): still the findings.
  setRisk({ kind: "ready", hostKey: HOST, summary: first });
  expect(screen.queryByTestId("risk-chat-header")).toBeNull();

  // Reopened, then a rerun leaves ready: the same summary back shows its findings.
  act(() => setChatting(KEY, true));
  expect(screen.getByTestId("risk-chat-header")).toBeTruthy();
  setRisk({ kind: "starting" });
  setRisk({ kind: "ready", hostKey: HOST, summary: first });
  expect(screen.queryByTestId("risk-chat-header")).toBeNull();
});

const reviewerModel = (state: "idle" | "working" | "needs-you") => ({
  ...emptySessionModel,
  synchronized: true,
  session: new AgentSession({
    id: SessionId.make("s-reviewer"),
    workspaceId: sessionFixture.workspaceId,
    harness: "codex",
    title: "Reviewer",
    cwd: "/tmp/review",
    worktreeId: null,
    state,
    permissionMode: "auto",
    model: null,
    effort: null,
    serviceTier: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 1,
    contextUsage: null,
    lastError: null,
    createdAt: sessionFixture.createdAt,
    updatedAt: sessionFixture.updatedAt,
  }),
});

test("an answer missing from the reviewer's idle session says so, and the strip goes", () => {
  act(() => askStore.setState({ [first.id]: [sent("a1", "t-gone")] }));

  const sessions = (state: "idle" | "working" | "needs-you") => ({
    sessions: { [sessionKey(HOST, "s-reviewer")]: reviewerModel(state) },
  });

  mount(<AskReviewer subjectKey={KEY} hostKey={HOST} summary={first} />, [capable(true)], {
    ...sessions("idle"),
  });

  expect(screen.queryByTestId("reviewer-answering")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Ask the reviewer" })).toHaveProperty(
    "disabled",
    false
  );
  cleanup();

  // While the session still works, the Turn may yet arrive: still answering.
  mount(<AskReviewer subjectKey={KEY} hostKey={HOST} summary={first} />, [capable(true)], {
    ...sessions("working"),
  });
  expect(screen.getByTestId("reviewer-answering")).toBeTruthy();
  cleanup();

  // Paused on the user mid-Turn: the answer may still come, so nothing reads as missing.
  mount(<AskReviewer subjectKey={KEY} hostKey={HOST} summary={first} />, [capable(true)], {
    ...sessions("needs-you"),
  });
  expect(screen.getByTestId("reviewer-answering")).toBeTruthy();
});

test("the conversation names an answer missing from the reviewer's session", () => {
  act(() => askStore.setState({ [first.id]: [sent("a1", "t-gone")] }));
  act(() => setChatting(KEY, true));
  setRisk({ kind: "ready", hostKey: HOST, summary: first });

  mount(<RiskColumnSlot {...props} />, [capable(true)], {
    sessions: { [sessionKey(HOST, "s-reviewer")]: reviewerModel("idle") },
  });

  expect(screen.getByTestId("reviewer-answer").textContent).toContain(MISSING_ANSWER);
});

test("a second question waits until the first is answered", () => {
  act(() =>
    askStore.setState({
      [first.id]: [{ id: "a1", question: "Why?", findingId: null, state: { kind: "sending" } }],
    })
  );
  mount(<AskReviewer subjectKey={KEY} hostKey={HOST} summary={first} />, [capable(true)]);

  expect(screen.getByTestId("reviewer-answering")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Ask the reviewer" })).toHaveProperty(
    "disabled",
    true
  );
});

test("an ask about a finding a refreshed summary dropped is about the whole change for good", () => {
  const withIt = pullSummary([finding("f1")]);
  const without = { ...withIt, findings: [] };

  act(() => setAskAbout(KEY, "f1"));

  const view = mount(<AskReviewer subjectKey={KEY} hostKey={HOST} summary={without} />, [
    capable(true),
  ]);

  view.rerender(<AskReviewer subjectKey={KEY} hostKey={HOST} summary={withIt} />);
  expect(screen.queryByText(/About “Finding f1”/)).toBeNull();
});
