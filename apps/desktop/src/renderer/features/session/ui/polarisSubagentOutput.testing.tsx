import "../../../test/dom.testing.ts";
// Loaded first, as the app does: SessionOutput alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  Actor,
  type ConnectionState,
  QueuedTurn,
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
import { afterEach } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import { type SessionModel, type TurnView } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { openSubagent } from "../output/actions.ts";
import { setOutputOpen, useOutputOpen } from "../output/open.ts";
import { stopOutboxRunners } from "../outboxRunner.ts";
import { uiKey } from "../state.ts";
import { SessionOutput } from "./SessionOutput.tsx";
import { drained } from "../drain.testing.ts";

/** Puts the bridge back after each test; call from every file that mounts. */
export const resetAfterEach = () =>
  afterEach(() => {
    cleanup();
    stopOutboxRunners();
    standInBridge(null);
  });

export const parent = SessionId.make("s1");

export const child = SessionId.make("s-neon");

export const at = "2026-12-09T10:00:00.000Z";

export const other = SessionId.make("s-opus");

export const polarisSubagent = (
  id: string,
  sessionId: SessionId,
  name: string,
  harness: HarnessKind
) =>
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

export const neon = polarisSubagent("sub-neon", child, "neon", "antigravity");

export const opus = polarisSubagent("sub-opus", other, "opus", "claude");

export const view = (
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

export const modelOf = (turns: ReadonlyArray<TurnView>, session: SessionData): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session,
  turns,
  pendingApprovals: [],
});

export const Output = ({ hostKey }: { readonly hostKey: string }) =>
  useOutputOpen(uiKey(hostKey, parent)) ? (
    <SessionOutput hostKey={hostKey} sessionId={parent} />
  ) : null;

export interface Case {
  /** The Subagent's own session runs a Turn. */
  readonly working?: boolean;
  /** The listing says its Harness steers (`steersAttachments`). */
  readonly steers?: boolean;
  readonly connection?: ConnectionState;
  /** Its own feed, in place of a synchronized one with a working Turn. */
  readonly own?: SessionModel;
  readonly subagent?: Subagent;
}

/** Its own session as the Daemon lists it. */
export const own0 = (): SessionData => ({
  ...asPlain(sessionFixture),
  id: child,
  state: "working",
});

let hosts = 0;

export const mount = (options: Case = {}) => {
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

  /** Replaces its own feed, as a new Snapshot or event would. */
  const feed = (model: SessionModel) =>
    act(() =>
      store.setState((state) => ({
        sessions: { ...state.sessions, [sessionKey(hostKey, child)]: model },
      }))
    );

  return { screen, bridge, show, feed, hostKey, store, own: own(child) };
};

export const commands = (bridge: ReturnType<typeof installFakeBridge>) =>
  bridge.sent("dispatch").map((d) => d.command);

/** Lets the listing and dispatch answers land. */
export const settle = () =>
  act(async () => {
    await drained();
  });

export const pane = (screen: ReturnType<typeof render>) =>
  within(screen.getByTestId("subagent-pane"));

export const type = (screen: ReturnType<typeof render>, name: string, text: string) =>
  fireEvent.change(pane(screen).getByRole("textbox", { name: `Message ${name}` }), {
    target: { value: text },
  });

export const draftOf = (screen: ReturnType<typeof render>, name: string) => {
  const field = pane(screen).getByRole("textbox", { name: `Message ${name}` });

  return field instanceof HTMLTextAreaElement ? field.value : null;
};

/** Holds the next dispatch until `land` answers it. */
export const holdDispatch = (bridge: ReturnType<typeof installFakeBridge>) => {
  let land: (() => void) | undefined;

  bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        land = () => resolve({ ok: true, value: { sequence: null } });
      })
  );

  return () =>
    act(async () => {
      land?.();
      await drained();
    });
};

export const queued = (id: string, prompt: string) =>
  new QueuedTurn({
    id: TurnId.make(id),
    sessionId: child,
    prompt,
    attachments: [],
    actor: Actor.cases.Client.make({}),
    queuedAt: at,
    editedAt: null,
    approves: true,
  });

export const steerTurn = (items: ReadonlyArray<TurnItem>) => [
  view("c0", { prompt: "Review the parser split", status: "working" }, { items }),
];
