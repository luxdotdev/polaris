/**
 * The Web App, a Linked Device, offers only the commands `decideDeviceAccess` admits for a browser
 * (ENG-1705); the Desktop App offers everything. Hosts here advertise every production Capability.
 */
import "../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../app/slots.tsx";
import {
  Capability,
  type Command,
  SessionId,
  SubagentId,
  TurnId,
  WorkspaceId,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import { dismissToast, TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../../shared/api.ts";
import { Commands, Placement } from "../../commands.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { shellCommands } from "../../shell/commands.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { turnWith } from "../../store/fixtures.testing.ts";
import { asPlain } from "../../store/plain.ts";
import { emptySessionModel } from "../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { actAs, CLIENTS } from "../../test/client.testing.ts";
import { standInBridge } from "../bridge.ts";
import { ArchiveCard } from "../settings/ui/AutoArchive.tsx";
import { SessionsPage } from "../settings/ui/SessionsPage.tsx";
import { settingsStore } from "../settings/store.ts";
import { SessionMenu } from "../sessions/ui/SessionMenu.tsx";
import { archiveSession } from "./archive.ts";
import { mayDispatch, SHARE_ROLE_REFUSAL, WEB_APP_REFUSAL } from "./deviceGrants.ts";
import { refusalText } from "./dispatch.ts";
import type { OutboxActions } from "./outbox.ts";
import { NewSessionPage } from "./ui/NewSessionPage.tsx";
import { SessionIntent } from "./ui/SessionIntent.tsx";
import { useShellMode } from "./ui/useShellMode.ts";
import { drained } from "./drain.testing.ts";
import { withoutIdleWork } from "./idle.testing.ts";

withoutIdleWork();

const HOST = "studio";

const WS = WorkspaceId.make("app");

const SOURCE = SessionId.make("source");

/** A Host with every Capability a production Daemon can advertise. */
const productionHost = (): HostView => {
  const view = hostView(HOST);

  return {
    ...view,
    // The Working strip's spinner verbs read `window.polaris`, which tests don't have.
    status: {
      ...view.status,
      capabilities: Capability.literals.filter((c) => c !== "harness.spinner-verbs"),
    },
  };
};

const WORKTREE = new Worktree({
  id: WorktreeId.make("wt-spike"),
  workspaceId: WS,
  path: "/code/app.worktrees/spike",
  branch: "spike/parser",
  head: "4f2c1a9",
  createdBySessionId: null,
  isMain: false,
});

const appState = (patch: Partial<AppState> = {}): AppState => {
  const model = hostModel([{ id: "app", sessions: [{ id: "source", state: "idle" }] }]);

  return {
    ...initialState,
    hosts: [productionHost()],
    hostModels: { [HOST]: { ...model, worktrees: new Map([[WORKTREE.id, WORKTREE]]) } },
    sessions: {
      [sessionKey(HOST, SOURCE)]: {
        ...emptySessionModel,
        synchronized: true,
        session: model.sessions.get(SOURCE)?.session ?? null,
        turns: [
          {
            turn: turnWith({ id: TurnId.make("t1"), sessionId: SOURCE, status: "completed" }),
            items: [],
            live: new Map(),
            subagents: [],
          },
        ],
      },
    },
    ...patch,
  };
};

const mount = async (children: ReactNode, patch: Partial<AppState> = {}) => {
  const store = createStore<AppState>(() => appState(patch));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );
  await act(drained);

  return { store, connection, navigation, commands };
};

const SIZES = ["clientHeight", "offsetHeight", "clientWidth", "offsetWidth"] as const;

/** Runs `body` with a laid-out page: the conversation is virtualized and shows no rows without one. */
const sized = async (body: () => Promise<Awaited<ReturnType<typeof mount>>>) => {
  const originals = SIZES.map(
    (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const
  );

  for (const name of SIZES)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => 800 });

  try {
    await body();
  } finally {
    for (const [name, descriptor] of originals)
      if (descriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, descriptor);
  }
};

const MODELS = {
  harness: "claude",
  models: [],
  switchesModel: true,
  backgroundsCommands: true,
  stopsSubagents: true,
  runsShellCommands: true,
  steersAttachments: false,
  access: { daybreak: "unknown", cvp: "unknown" },
  fetchedAt: "2026-12-16T00:00:00.000Z",
} as const;

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  bridge.answerOk("harness.models", MODELS);
  bridge.answer("dispatch", () => ({ ok: true, value: { sequence: null } }));
  bridge.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
});

afterEach(() => {
  cleanup();
  // An Archive's toast outlives its test in sonner's history; a later Toaster would show it.
  dismissToast();
  standInBridge(null);
  settingsStore.setState((s) => ({ sessions: { ...s.sessions, deleteMergedBranch: false } }));
});

const sessionId = SessionId.make("s1");

const start = (placement: Parameters<typeof Commands.StartSession>[0]["placement"]) =>
  Commands.StartSession({
    sessionId,
    workspaceId: WS,
    harness: "claude",
    placement,
    permissionMode: "auto",
    model: null,
    effort: null,
    prompt: "Fix the parser",
    attachments: [],
  });

/** [what, command, whether the Web App may send it]; the Desktop App may send each. */
const PAYLOADS: ReadonlyArray<readonly [string, Command, boolean]> = [
  ["a start in place", start(Placement.InPlace()), true],
  [
    "a start on a new worktree from HEAD",
    start(Placement.NewWorktree({ branch: "b", baseRef: null })),
    true,
  ],
  [
    "a start on a new worktree from main",
    start(Placement.NewWorktree({ branch: "b", baseRef: "main" })),
    false,
  ],
  [
    "a start in an existing worktree",
    start(Placement.ExistingWorktree({ path: WORKTREE.path })),
    false,
  ],
  [
    "an archive keeping the branch",
    Commands.ArchiveSession({ sessionId, deleteMergedBranch: false }),
    true,
  ],
  [
    "an archive deleting the branch",
    Commands.ArchiveSession({ sessionId, deleteMergedBranch: true }),
    false,
  ],
  ["a Turn", Commands.SendTurn({ sessionId, prompt: "go", attachments: [] }), true],
  [
    "a fork",
    Commands.ForkSession({
      sessionId,
      fromSessionId: SOURCE,
      fromTurnId: TurnId.make("t1"),
      harness: "claude",
      model: null,
      effort: null,
    }),
    true,
  ],
  [
    "stopping a subagent",
    Commands.StopSubagent({ sessionId, subagentId: SubagentId.make("sa-1") }),
    true,
  ],
  ["a shell command", Commands.RunShellCommand({ sessionId, command: "ls" }), false],
  ["Resume at reset", Commands.SetResumeAtReset({ sessionId, resumeAtReset: true }), false],
  ["hiding a workspace", Commands.SetWorkspaceHidden({ workspaceId: WS, hidden: true }), false],
  ["removing a workspace", Commands.RemoveWorkspace({ workspaceId: WS }), false],
  ["registering a folder", Commands.RegisterWorkspace({ path: "/code/new", name: null }), false],
];

describe.each(CLIENTS)("the %s", (client) => {
  const web = client === "Web App";

  beforeEach(() => actAs(client));

  test.each(PAYLOADS)(
    "may send %s only as a Linked Device's grant admits",
    (_, command, device) => {
      expect(mayDispatch(command)).toBe(!web || device);
    }
  );

  test("says what a NotGranted refusal means here", () => {
    // As the Web App's bridge maps a Linked Device's refusal, and as a Share role's arrives.
    const device = {
      code: "NotGranted",
      message: "dispatch:RunShellCommand is not available in the Web App",
    };

    const share = { code: "NotGranted", message: "dispatch:SendTurn needs the turn Grant" };

    expect(refusalText(web ? device : share)).toBe(web ? WEB_APP_REFUSAL : SHARE_ROLE_REFUSAL);
  });

  test("archives with Settings' branch deletion only where it may delete one", async () => {
    settingsStore.setState((s) => ({ sessions: { ...s.sessions, deleteMergedBranch: true } }));

    expect(await archiveSession(HOST, sessionId, "Parser")).toBe(true);
    expect(bridge.sent("dispatch").map(({ command }) => command)).toMatchObject([
      Commands.ArchiveSession({ sessionId, deleteMergedBranch: !web }),
    ]);
  });

  test("Settings offers Delete merged branches only where an Archive may delete one", async () => {
    bridge.answerOk("sessions.autoArchive", { afterDays: 7 });
    await mount(<ArchiveCard />);

    expect(screen.queryByText("Delete merged branches") === null).toBe(web);
    expect(screen.queryByText("Archive dormant sessions") === null).toBe(false);
  });

  test("Settings → Sessions offers Workspace edits only in the Desktop App", async () => {
    // The gate is the Client's, not a Host's: no Host keeps the page's other reads quiet.
    await mount(<SessionsPage />, { hosts: [], hostModels: {}, sessions: {} });

    expect(screen.queryByText("Start on a new worktree") === null).toBe(false);
    expect(screen.queryByText("Unpinned workspaces") === null).toBe(web);
    expect(screen.queryByText("Worker worktree setup") === null).toBe(web);
  });

  test("a new session offers Fork a turn in both, and existing worktrees only in the Desktop App", async () => {
    await mount(<NewSessionPage hostKey={HOST} workspaceId={WS} onStarted={() => undefined} />);

    expect(screen.queryByTestId("harness-fork")).not.toBeNull();

    fireEvent.keyDown(screen.getByTestId("placement"), { key: "Enter" });
    expect(await screen.findByRole("menuitem", { name: "On a new worktree" })).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: "spike/parser" }) === null).toBe(web);
  });

  test("a session's menu offers Fork… and Archive", async () => {
    const entry = appState().hostModels[HOST]?.sessions.get(SOURCE);

    if (entry === undefined) throw new Error("the fixture has the source session");
    const forkable = { ...entry, session: { ...entry.session, turnCount: 1 } };

    await mount(
      <SessionMenu hostKey={HOST} entry={forkable} onRename={() => undefined}>
        <span>source row</span>
      </SessionMenu>
    );
    fireEvent.contextMenu(screen.getByText("source row"));

    expect(await screen.findByRole("menuitem", { name: "Archive" })).not.toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Fork…" })).not.toBeNull();
  });

  test("a limited session offers Resume at reset only in the Desktop App", async () => {
    const state = appState();
    const model = state.sessions[sessionKey(HOST, SOURCE)];

    if (model?.session == null) throw new Error("the fixture has the source session");

    const limited = {
      ...asPlain(model.session),
      state: "limited" as const,
      limitResetsAt: "2026-12-16T18:00:00.000Z",
    };

    const stopped = model.turns.map((t) => ({
      ...t,
      turn: turnWith({ id: t.turn.id, sessionId: SOURCE, status: "interrupted" }),
    }));

    await sized(() =>
      mount(<SessionIntent hostKey={HOST} sessionId={SOURCE} />, {
        sessions: { [sessionKey(HOST, SOURCE)]: { ...model, session: limited, turns: stopped } },
      })
    );

    expect(screen.queryByTestId("limit-card")).not.toBeNull();
    expect(screen.queryByText("Resume at reset") === null).toBe(web);
  });

  test("a composer draft starting with ! is a shell command only in the Desktop App", async () => {
    // SAFETY: shell mode reads the outbox only on submit, which this test never does.
    const outbox = {} as OutboxActions;

    const Probe = () => {
      const shell = useShellMode({
        hostKey: HOST,
        uiKey: "probe",
        sessionId: SOURCE,
        harness: "claude",
        mode: { kind: "send" },
        draft: "!ls",
        where: "~/code/app",
        outbox,
        elsewhere: false,
      });

      return <span data-testid="shell">{String(shell.active)}</span>;
    };

    await mount(<Probe />);

    expect(screen.getByTestId("shell").textContent).toBe(String(!web));
  });

  test("the shortcuts and palette leave out what a Linked Device can't send", async () => {
    const { connection, navigation, commands } = await mount(null);

    commands.register(shellCommands({ connection, navigation, dark: () => false }));
    act(() => navigation.actions.selectWorkspace({ hostKey: HOST, workspaceId: WS }));

    // ⌘O registers a folder; Archive keeps the branch, so both Clients archive.
    expect(commands.enabled("workspace.add")).toBe(!web);
    act(() => navigation.actions.selectSession({ hostKey: HOST, sessionId: SOURCE }));
    expect(commands.enabled("session.archive")).toBe(true);
  });
});
