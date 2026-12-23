import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  PlanLimit,
  type PlanLimitChange,
  SessionStreamItem,
  TurnDetail,
  UsageStreamItem,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Plain } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import {
  seq,
  session as sessionFixture,
  sessionId,
  turnWith,
} from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import { applySessionItems, emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { uiKey } from "../state.ts";
import { resetLive } from "../../harness/live.ts";
import { codexBarStore, flipCodexBar } from "../../settings/codexBar.ts";
import { UNREAD } from "../../settings/model/byHost.ts";
import { SessionComposer } from "./SessionComposer.tsx";
import { resetUsageCloses } from "./useUsageLow.ts";
import { drained } from "../drain.testing.ts";

type Limit = Plain<PlanLimit>;

type Change = Plain<PlanLimitChange>;

const START = Date.parse("2026-12-07T10:00:00.000Z");

const RESET = "2026-12-07T12:00:00.000Z";

const HOSTS = ["studio", "pi"] as const;

const weekly = (patch: Partial<Limit>): Limit => ({
  provider: "claude",
  account: null,
  source: "harness",
  harness: "claude",
  kind: "weekly",
  scope: null,
  windowMinutes: 10_080,
  usedPercent: 92,
  status: "ok",
  resetsAt: RESET,
  observedAt: "2026-12-07T09:00:00.000Z",
  plan: "max",
  weeklyPerSession: null,
  ...patch,
});

const model = applySessionItems(emptySessionModel, [
  SessionStreamItem.cases.Snapshot.make({
    sequence: seq(1),
    session: sessionFixture,
    turns: [new TurnDetail({ turn: turnWith({ status: "completed" }), items: [], subagents: [] })],
    pendingApprovals: [],
  }),
  SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) }),
]);

interface View {
  readonly hostKey: string;
  readonly harness: string;
  readonly model: string;
}

const CLAUDE: View = { hostKey: "studio", harness: "claude", model: "claude-opus-5-5" };

/** The real composer on two connected Hosts with `usage`, its Plan Limits fed through the bridge. */
const mount = () => {
  const bridge: FakeBridge = installFakeBridge();

  bridge.answer("harness.models", ({ harness }) => ({
    ok: true,
    value: {
      harness,
      models: [],
      switchesModel: true,
      backgroundsCommands: false,
      runsShellCommands: false,
      steersAttachments: false,
      stopsSubagents: true,
      access: { daybreak: "unknown", cvp: "unknown" },
      fetchedAt: "2026-12-07T09:00:00.000Z",
    },
  }));

  const store: StoreApi<AppState> = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS.map((key) => {
      const view = hostView(key);

      return { ...view, status: { ...view.status, capabilities: ["usage"] } };
    }),
    hostModels: Object.fromEntries(
      HOSTS.map((key) => [key, hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }])])
    ),
    sessions: Object.fromEntries(HOSTS.map((key) => [sessionKey(key, sessionId), model])),
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const outbox = { steer: () => {}, queue: () => {}, retry: () => {}, edit: () => {} };

  const element = (v: View) => (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionComposer
          hostKey={v.hostKey}
          uiKey={uiKey(v.hostKey, sessionId)}
          harness={v.harness}
          session={{
            ...asPlain(sessionFixture),
            harness: v.harness,
            model: v.model,
            state: "idle",
          }}
          model={model}
          branch={undefined}
          outbox={outbox}
        />
      </TooltipProvider>
    </AppProvider>
  );

  const rendered = render(element(CLAUDE));

  /** Pushes `changes` into `hostKey`'s plan-limits feed, as the Daemon would. */
  const send = (hostKey: string, changes: ReadonlyArray<Change>) =>
    act(() => {
      for (const f of bridge.feeds("plan-limits"))
        if (f.input.hostKey === hostKey && !f.closed()) f.listener.items(changes);
    });

  /** Each reading as the Daemon sends it, a `PlanLimitChanged`. */
  const feed = (hostKey: string, limits: ReadonlyArray<Limit>) =>
    send(
      hostKey,
      limits.map((limit) =>
        UsageStreamItem.cases.PlanLimitChanged.make({ limit: PlanLimit.make(limit) })
      )
    );

  const show = (v: View) => act(() => rendered.rerender(element(v)));

  /** Lets the composer's clock catch up (its first tick is a zero-delay timer). */
  const settle = () => act(async () => await drained());

  return { bridge, feed, send, show, settle };
};

const usageRow = () => screen.queryByTestId("notice-usage");

const close = () =>
  act(() => {
    const row = usageRow();

    if (row === null) throw new Error("expected the usage notice");
    fireEvent.click(row.querySelector('[aria-label="Close"]') ?? row);
  });

beforeEach(() => {
  codexBarStore.setState({}, true);
  setSystemTime(START);
  resetUsageCloses();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetLive();
  setSystemTime();
});

describe("closing the composer's usage notice", () => {
  test("with a known reset, survives less left and switching Model, Harness and Host, then ends at the reset", async () => {
    const { feed, show, settle } = mount();

    feed("studio", [weekly({})]);
    expect(usageRow()?.textContent).toContain("8% left");
    close();
    expect(usageRow()).toBeNull();

    feed("studio", [weekly({ usedPercent: 97 })]);
    expect(usageRow()).toBeNull();

    show({ ...CLAUDE, model: "claude-sonnet-5-5" });
    show({ hostKey: "studio", harness: "codex", model: "gpt-6.2-sol" });
    show({ ...CLAUDE, hostKey: "pi" });
    feed("pi", []);
    show(CLAUDE);
    expect(usageRow()).toBeNull();

    setSystemTime(Date.parse(RESET));
    show({ ...CLAUDE, hostKey: "pi" });
    show(CLAUDE);
    feed("studio", [weekly({ usedPercent: 97, resetsAt: "2026-12-07T17:00:00.000Z" })]);
    await settle();
    expect(usageRow()?.textContent).toContain("3% left");
  });

  test("with no known reset, outlives the window expiring and ends only when it is seen to recover", () => {
    const { feed, show } = mount();
    const noReset = (usedPercent: number) => weekly({ usedPercent, resetsAt: null });

    feed("studio", [noReset(95)]);
    close();
    expect(usageRow()).toBeNull();

    feed("studio", [weekly({ usedPercent: 95, resetsAt: "2026-12-07T09:30:00.000Z" })]);
    show({ ...CLAUDE, model: "claude-sonnet-5-5" });
    feed("studio", [noReset(95)]);
    show(CLAUDE);
    expect(usageRow()).toBeNull();

    feed("studio", [noReset(40)]);
    feed("studio", [noReset(95)]);
    expect(usageRow()?.textContent).toContain("5% left");
  });

  test("a PlanLimitRemoved retracts a five-hour window, and its warning goes with it", () => {
    const { feed, send } = mount();

    feed("studio", [
      weekly({ usedPercent: 40 }),
      weekly({ kind: "five-hour", windowMinutes: 300, usedPercent: 95 }),
    ]);
    expect(usageRow()?.textContent).toContain("5% left");

    send("studio", [
      UsageStreamItem.cases.PlanLimitRemoved.make({
        provider: "claude",
        account: null,
        kind: "five-hour",
      }),
    ]);
    expect(usageRow()).toBeNull();
  });
});

describe("Claude Ultra, which has no five-hour window (ENG-1342)", () => {
  const planChanged = (plan: string, observedAt: string) =>
    UsageStreamItem.cases.PlanEvidenceChanged.make({
      evidence: { provider: "claude", account: null, plan, observedAt },
    });

  const reachedMax = weekly({
    kind: "five-hour",
    windowMinutes: 300,
    usedPercent: 100,
    status: "reached",
    plan: "max",
  });

  test("newer Ultra evidence on its own clears a reached Max five-hour window, whatever comes after", () => {
    const { feed, send } = mount();

    feed("studio", [reachedMax]);
    expect(usageRow()).not.toBeNull();

    send("studio", [planChanged("ultra", "2026-12-07T09:59:00.000Z")]);
    expect(usageRow()).toBeNull();

    // An older plan replayed late, and the stale window again, bring nothing back.
    send("studio", [planChanged("max", "2026-12-07T08:00:00.000Z")]);
    feed("studio", [reachedMax]);
    expect(usageRow()).toBeNull();
  });

  test("evidence from one Host says nothing about another", () => {
    const { feed, send, show } = mount();

    feed("studio", [reachedMax]);
    show({ ...CLAUDE, hostKey: "pi" });
    send("pi", [planChanged("ultra", "2026-12-07T09:59:00.000Z")]);
    show(CLAUDE);
    expect(usageRow()).not.toBeNull();
  });
});

describe("CodexBar switched off on the Host", () => {
  test("drops its readings from the composer at once; a fresh one after it's back on shows again", async () => {
    const { bridge, feed } = mount();
    const fromCodexBar = weekly({ source: "codexbar", account: "acct", usedPercent: 95 });

    bridge.answerOk("usage.setCodexbar", null);
    codexBarStore.setState({ studio: { ...UNREAD, known: true, confirmed: true } }, true);
    feed("studio", [weekly({ usedPercent: 40 }), fromCodexBar]);
    expect(usageRow()?.textContent).toContain("5% left");

    await act(async () => {
      flipCodexBar("studio", false);
      await drained();
    });
    expect(usageRow()).toBeNull();

    feed("studio", [fromCodexBar]);
    expect(usageRow()).toBeNull();

    await act(async () => {
      flipCodexBar("studio", true);
      await drained();
    });
    expect(usageRow()).toBeNull();

    feed("studio", [fromCodexBar]);
    expect(usageRow()?.textContent).toContain("5% left");
  });
});
