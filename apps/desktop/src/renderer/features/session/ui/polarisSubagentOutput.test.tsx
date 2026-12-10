import "../../../test/dom.testing.ts";
// Loaded first, as the app does: SessionOutput alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  type ConnectionState,
  type HarnessKind,
  ModelId,
  SessionId,
  Subagent,
  SubagentId,
  SubagentSource,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import {
  emptySessionModel,
  type SessionModel,
  type TurnView,
} from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { openSubagent } from "../output/actions.ts";
import { setOutputOpen, useOutputOpen } from "../output/open.ts";
import { uiKey } from "../state.ts";
import { SessionOutput } from "./SessionOutput.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const parent = SessionId.make("s1");

const child = SessionId.make("s-neon");

const at = "2026-12-09T10:00:00.000Z";

const other = SessionId.make("s-opus");

const polarisSubagent = (id: string, sessionId: SessionId, name: string, harness: HarnessKind) =>
  new Subagent({
    id: SubagentId.make(id),
    sessionId: parent,
    turnId: TurnId.make("t0"),
    source: SubagentSource.cases.Polaris.make({ sessionId, name, harness }),
    parentItemId: null,
    title: "Review the parser split",
    agent: null,
    model: ModelId.make("gemini-4-neon-medium"),
    background: true,
    status: "working",
    startedAt: at,
    endedAt: null,
  });

const neon = polarisSubagent("sub-neon", child, "neon", "antigravity");

const opus = polarisSubagent("sub-opus", other, "opus", "claude");

const view = (
  id: string,
  patch: Parameters<typeof turnWith>[0],
  extra: Partial<TurnView> = {}
) => ({
  turn: turnWith({ id: TurnId.make(id), startedAt: at, ...patch }),
  items: [],
  live: new Map(),
  subagents: [],
  ...extra,
});

const modelOf = (turns: ReadonlyArray<TurnView>, session: SessionData): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session,
  turns,
  pendingApprovals: [],
});

const Output = ({ hostKey }: { readonly hostKey: string }) =>
  useOutputOpen(uiKey(hostKey, parent)) ? (
    <SessionOutput hostKey={hostKey} sessionId={parent} />
  ) : null;

interface Case {
  /** The Subagent's own session runs a Turn. */
  readonly working?: boolean;
  /** The listing says its Harness steers (`steersAttachments`). */
  readonly steers?: boolean;
  readonly connection?: ConnectionState;
  /** Its own feed, in place of a synchronized one with a working Turn. */
  readonly own?: SessionModel;
  readonly subagent?: Subagent;
}

let hosts = 0;

const mount = (options: Case = {}) => {
  const { working = true, steers = false, connection: state = "connected" } = options;
  const shown = options.subagent ?? neon;
  const harness = shown === opus ? "claude" : "antigravity";
  hosts += 1;
  // A fresh Host each time: Harness listings are cached per Host.
  const hostKey = `polaris-subagent-host-${hosts}`;
  const bridge = installFakeBridge();
  bridge.refuse("git.diff", { code: "NotFound", message: "No checkpoint" });

  bridge.answerOk("harness.models", {
    harness,
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: steers,
    access: { daybreak: "unknown", cvp: "unknown" },
    fetchedAt: at,
  });

  const host = hostView(hostKey, state);
  const idle: SessionData = { ...asPlain(sessionFixture), id: parent, state: "idle" };

  const own = (id: SessionId): SessionData => ({
    ...asPlain(sessionFixture),
    id,
    state: working ? "working" : "idle",
  });

  const parentTurns = [
    view(
      "t0",
      { status: "completed" },
      {
        subagents: [neon, opus].map((subagent) => ({ subagent, items: [], live: new Map() })),
      }
    ),
  ];

  const childTurns = [
    view(
      "c0",
      { prompt: "Review the parser split", status: working ? "working" : "completed" },
      {
        items: [TurnItem.cases.AssistantMessage.make({ id: "m0", text: "Reading parser.ts" })],
      }
    ),
  ];

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...host,
        status: { ...host.status, capabilities: ["session.subagents", "session.steer"] },
      },
    ],
    hostModels: { [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]) },
    sessions: {
      [sessionKey(hostKey, parent)]: modelOf(parentTurns, idle),
      [sessionKey(hostKey, child)]: options.own ?? modelOf(childTurns, own(child)),
      [sessionKey(hostKey, other)]: modelOf(childTurns, own(other)),
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <Output hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  const show = (subagent: Subagent) =>
    act(() => openSubagent({ hostKey, workspaceId: "w1" }, parent, subagent.id));

  act(() => setOutputOpen(uiKey(hostKey, parent), true));
  show(shown);

  return { screen, bridge, show };
};

const commands = (bridge: ReturnType<typeof installFakeBridge>) =>
  bridge.sent("dispatch").map((d) => d.command);

/** Lets the listing and dispatch answers land. */
const settle = () =>
  act(async () => {
    await Bun.sleep(5);
  });

const pane = (screen: ReturnType<typeof render>) => within(screen.getByTestId("subagent-pane"));

const type = (screen: ReturnType<typeof render>, name: string, text: string) =>
  fireEvent.change(pane(screen).getByRole("textbox", { name: `Message ${name}` }), {
    target: { value: text },
  });

const draftOf = (screen: ReturnType<typeof render>, name: string) => {
  const field = pane(screen).getByRole("textbox", { name: `Message ${name}` });

  return field instanceof HTMLTextAreaElement ? field.value : null;
};

test("a Polaris Subagent's tab shows its name, model and Harness, and its own transcript", () => {
  const { screen } = mount();

  expect(pane(screen).getByText("neon")).not.toBeNull();
  expect(pane(screen).getByTestId("subagent-byline").textContent).toBe(
    "gemini-4-neon-medium · Antigravity CLI"
  );
  expect(pane(screen).getByText("Reading parser.ts")).not.toBeNull();
});

test("between its Turns, Send sends it a Turn", async () => {
  const { screen, bridge } = mount({ working: false });
  type(screen, "neon", "Check the error paths too");
  await act(async () => {
    fireEvent.click(pane(screen).getByRole("button", { name: "Send" }));
    await Bun.sleep(5);
  });

  expect(commands(bridge)).toEqual([
    Commands.SendTurn({ sessionId: child, prompt: "Check the error paths too", attachments: [] }),
  ]);
});

test("while it works on a Harness that can't steer, the composer says it queues, and Stop interrupts", async () => {
  const { screen, bridge } = mount();
  await settle();
  const field = pane(screen).getByRole("textbox", { name: "Message neon" });

  expect(field.getAttribute("placeholder")).toBe("Queue a message for neon after this turn");
  type(screen, "neon", "Check the error paths too");
  await act(async () => {
    fireEvent.click(pane(screen).getByRole("button", { name: "Queue" }));
    await Bun.sleep(5);
  });
  fireEvent.click(pane(screen).getByRole("button", { name: "Stop neon" }));
  await settle();

  expect(commands(bridge)).toEqual([
    Commands.SendTurn({ sessionId: child, prompt: "Check the error paths too", attachments: [] }),
    Commands.Interrupt({ sessionId: child }),
  ]);
});

test("while it works on a Harness that steers, the composer steers its Turn", async () => {
  const { screen, bridge } = mount({ steers: true });
  await settle();
  type(screen, "neon", "Skip the lexer");
  await act(async () => {
    fireEvent.click(pane(screen).getByRole("button", { name: "Steer" }));
    await Bun.sleep(5);
  });

  expect(commands(bridge)).toEqual([Commands.Steer({ sessionId: child, text: "Skip the lexer" })]);
});

test("each Subagent keeps its own draft: switching in the roster never carries one over", async () => {
  const { screen, show } = mount();
  await settle();
  type(screen, "neon", "For neon only");
  show(opus);

  expect(draftOf(screen, "opus")).toBe("");
  type(screen, "opus", "For opus");
  show(neon);

  expect(draftOf(screen, "neon")).toBe("For neon only");
});

test("a slow acknowledgement clears only the text it sent, not what was typed since", async () => {
  const { screen, bridge } = mount({ working: false });
  let land: (() => void) | undefined;

  bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        land = () => resolve({ ok: true, value: { sequence: null } });
      })
  );
  type(screen, "neon", "First");
  fireEvent.click(pane(screen).getByRole("button", { name: "Send" }));
  await settle();
  type(screen, "neon", "First\nAnd a second thought");
  await act(async () => {
    land?.();
    await Bun.sleep(5);
  });

  expect(draftOf(screen, "neon")).toBe("And a second thought");
});

test("before its feed's Snapshot lands it says so, and a synchronized empty feed says nothing yet", async () => {
  const loading = mount({ own: emptySessionModel });

  expect(pane(loading.screen).getByTestId("subagent-feed-note").textContent).toBe(
    "Loading its transcript"
  );
  cleanup();
  const empty = mount({ own: { ...emptySessionModel, synchronized: true } });

  expect(pane(empty.screen).getByTestId("subagent-feed-note").textContent).toBe("Nothing yet");
  await settle();
});

test("while its Host is away the output stays, dimmed and stilled, and Stop and the composer wait", async () => {
  const { screen, bridge } = mount({ connection: "reconnecting" });
  await settle();
  const away = (text: string) => text.startsWith("Reconnecting to polaris-subagent-host-");
  const transcript = pane(screen).getByTestId("subagent-pane-transcript");

  expect(transcript.getAttribute("data-feed")).toBe("away");
  expect(transcript.className).toContain("opacity-(--opacity-dimmed)");
  expect(within(transcript).getByText("Reading parser.ts")).not.toBeNull();
  expect(away(pane(screen).getByTestId("subagent-status").textContent ?? "")).toBe(true);
  expect(
    screen.getByTestId("subagent-pane").querySelector("[data-working], [data-moving]")
  ).toBeNull();
  expect(pane(screen).queryByTestId("subagent-stop")).toBeNull();

  const stop = pane(screen).getByTestId("subagent-stop-unable");

  expect(away(stop.getAttribute("aria-label")?.replace("Stop neon: ", "") ?? "")).toBe(true);
  fireEvent.click(stop);
  type(screen, "neon", "Hello");

  expect(pane(screen).getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
  expect(commands(bridge)).toEqual([]);
});
