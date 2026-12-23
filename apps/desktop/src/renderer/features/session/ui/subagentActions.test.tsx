import "../../../test/dom.testing.ts";
// Loaded first, as the app does: SessionOutput alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  type Capability,
  SessionId,
  Subagent,
  SubagentId,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import type { SessionModel, SubagentView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { subagentCard } from "../model/subagents.ts";
import { openSubagent } from "../output/actions.ts";
import { useOutputOpen } from "../output/open.ts";
import { uiKey } from "../state.ts";
import { EntryView } from "./entries.tsx";
import { SessionTargetContext } from "./polarisTool/target.ts";
import { SessionOutput } from "./SessionOutput.tsx";
import { drained } from "../drain.testing.ts";

const sessionId = SessionId.make("s1");

const restores: Array<() => void> = [];

/** Layout happy-dom lacks: the pane's transcript scrolls, its report sits 900px into it. */
const fakeLayout = () => {
  const tops = new WeakMap<Element, number>();
  const isPane = (el: Element) => el.getAttribute("data-testid") === "subagent-pane-transcript";

  const fake = (
    key: "scrollTop" | "scrollHeight" | "getBoundingClientRect",
    d: PropertyDescriptor
  ) => {
    const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, ...d });
    restores.push(() =>
      before === undefined
        ? Reflect.deleteProperty(HTMLElement.prototype, key)
        : Object.defineProperty(HTMLElement.prototype, key, before)
    );
  };

  /** The pane at 100px; its report 900px into its content, moving up as the pane scrolls. */
  const topOf = (el: Element) => {
    const pane = el.closest("[data-testid=subagent-pane-transcript]");

    if (el.getAttribute("data-testid") === "subagent-pane-report" && pane !== null)
      return 100 + 900 - (tops.get(pane) ?? 0);

    return isPane(el) ? 100 : 0;
  };

  fake("scrollTop", {
    get(this: Element) {
      return tops.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      tops.set(this, value);
    },
  });
  fake("scrollHeight", {
    get(this: Element) {
      return isPane(this) ? 2000 : 0;
    },
  });
  fake("getBoundingClientRect", {
    value(this: Element) {
      return DOMRect.fromRect({ x: 0, y: topOf(this), width: 400, height: 300 });
    },
  });
};

beforeEach(fakeLayout);

afterEach(() => {
  cleanup();
  standInBridge(null);

  for (const restore of restores.splice(0).reverse()) restore();
});

const view = (status: "working" | "completed"): SubagentView => ({
  subagent: new Subagent({
    id: SubagentId.make("sub1"),
    sessionId,
    turnId: TurnId.make("t1"),
    parentItemId: "call1",
    title: "Find the flaky test",
    agent: "Explore",
    model: null,
    status,
    startedAt: "2026-10-01T00:00:00.000Z",
    endedAt: status === "working" ? null : "2026-10-01T00:00:30.000Z",
    report: status === "working" ? null : "The flake is a shared temp dir.",
  }),
  items: [TurnItem.cases.AssistantMessage.make({ id: "m1", text: "Reading the test" })],
  live: new Map(),
});

let hosts = 0;

interface Mount {
  readonly status: "working" | "completed";
  readonly capabilities?: ReadonlyArray<Capability> | undefined;
  readonly stopsSubagents?: boolean;
}

/** The transcript's card for one Subagent, and Output as the lane shows it once open. */
const mount = async ({
  status,
  capabilities = ["session.subagents", "session.stop-subagent"],
  stopsSubagents = true,
}: Mount) => {
  hosts += 1;
  const hostKey = `subagent-actions-${hosts}`;
  const bridge = installFakeBridge();
  bridge.refuse("git.diff", { code: "NotFound", message: "No checkpoint" });
  bridge.refuse("session.turns", { code: "NotFound", message: "No older Turns" });
  bridge.answerOk("harness.models", {
    harness: "claude",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: "2026-10-20T00:00:00.000Z",
  });
  const sub = view(status);

  const model: SessionModel = {
    // SAFETY: any positive sequence stands for a synchronized feed here.
    sequence: 1 as SessionModel["sequence"],
    synchronized: true,
    session: { ...asPlain(sessionFixture), state: status === "working" ? "working" : "idle" },
    turns: [
      {
        turn: turnWith({ id: TurnId.make("t1"), index: 1, status: "completed" }),
        items: [],
        live: new Map(),
        subagents: [sub],
      },
    ],
    pendingApprovals: [],
  };

  const host = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...host, status: { ...host.status, capabilities: [...capabilities] } }],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: { [sessionKey(hostKey, sessionId)]: model },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const Output = () =>
    useOutputOpen(uiKey(hostKey, sessionId)) ? (
      <SessionOutput hostKey={hostKey} sessionId={sessionId} />
    ) : null;

  const entry = { kind: "subagent" as const, card: subagentCard(sub, undefined) };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionTargetContext.Provider value={{ hostKey, sessionId }}>
          <div data-testid="transcript">
            <EntryView
              entry={entry}
              ctx={{
                hue: "claude",
                onOpenDiff: () => undefined,
                onOpenSubagent: (id, at) =>
                  openSubagent({ hostKey, workspaceId: "w1" }, sessionId, id, at),
              }}
            />
          </div>
        </SessionTargetContext.Provider>
        <Output />
      </TooltipProvider>
    </AppProvider>
  );

  // Let the Models listing answer.
  await act(async () => {
    await drained();
  });

  return { bridge, screen, hostKey, card: within(screen.getByTestId("transcript")) };
};

test("a finished subagent's card opens its report in Output, scrolled to the report's start", async () => {
  const { screen, card } = await mount({ status: "completed" });

  expect(card.queryByRole("button", { name: /^Stop/ })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Open Explore's report in output" }));

  const pane = within(screen.getByTestId("subagent-pane"));
  expect(pane.getByText("The flake is a shared temp dir.")).not.toBeNull();
  expect(screen.getByTestId("subagent-pane-transcript").scrollTop).toBe(900);
});

test("a working subagent's card opens it live in Output, at its end", async () => {
  const { screen, card } = await mount({ status: "working" });

  fireEvent.click(card.getByRole("button", { name: "Open Explore in output" }));

  expect(screen.getByTestId("subagent-pane").dataset.status).toBe("working");
  expect(screen.getByTestId("subagent-pane-transcript").scrollTop).toBe(2000);
});

test("Stop on a working subagent, from its card or its tab, sends StopSubagent", async () => {
  const { bridge, screen, card, hostKey } = await mount({ status: "working" });

  fireEvent.click(card.getByRole("button", { name: "Stop Explore" }));
  fireEvent.click(card.getByRole("button", { name: "Open Explore in output" }));
  const pane = within(screen.getByTestId("subagent-pane"));
  fireEvent.click(pane.getByRole("button", { name: "Stop Explore" }));
  await act(async () => {
    await drained();
  });

  const stop = Commands.StopSubagent({ sessionId, subagentId: SubagentId.make("sub1") });
  expect(bridge.sent("dispatch")).toMatchObject([
    { hostKey, command: stop },
    { hostKey, command: stop },
  ]);
});

test.each([
  ["a Harness that can't", undefined, false, "Claude Code can't stop one subagent."],
  [
    "a Host without the capability",
    ["session.subagents"] as const,
    true,
    "is too old to stop one subagent.",
  ],
])("%s: the card offers no Stop, and the tab says why", async (_, capabilities, stops, why) => {
  const { bridge, screen, card } = await mount({
    status: "working",
    capabilities,
    stopsSubagents: stops,
  });

  expect(card.queryByRole("button", { name: "Stop Explore" })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Open Explore in output" }));

  const unable = within(screen.getByTestId("subagent-pane")).getByRole("button", {
    name: new RegExp(`^Stop Explore: .*${why.replace(".", "\\.")}$`),
  });

  fireEvent.click(unable);

  expect(unable.getAttribute("aria-disabled")).toBe("true");
  expect(bridge.sent("dispatch")).toEqual([]);
});
