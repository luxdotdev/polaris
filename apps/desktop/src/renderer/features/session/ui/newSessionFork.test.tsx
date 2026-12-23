import "../../../test/dom.testing.ts";
import {
  type Command,
  type PermissionMode,
  SessionId,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { forkPage, forkPicks } from "./forkSourceView.ts";
import { clearStarting, isStarting } from "../starting.ts";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { turnWith } from "../../../store/fixtures.testing.ts";
import { emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { patchSessionUi, uiKey, useSessionUi } from "../state.ts";
import { NewSessionPage } from "./NewSessionPage.tsx";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  forkPicks.clear();
  clearStarting();
});

const MODES: ReadonlyArray<PermissionMode> = ["supervised", "auto-edits", "auto"];

const probe = (harness: string, status: "ready" | "needs-sign-in") => ({
  harness,
  status,
  version: "2.1.300",
  minVersion: "2.0.0",
  signInKind: null,
  olderThanTested: null,
  detail: null,
  signInArgv: status === "ready" ? null : [harness, "login"],
  permissionModes: MODES,
});

let hosts = 0;

interface Case {
  /** The source session's Harness is ready on the Host. */
  readonly sourceReady?: boolean;
  /** The Daemon refuses the prompt's SendTurn after accepting the ForkSession. */
  readonly refuseTurn?: boolean;
}

/** The new-session page on a Host with Codex ready and one finished Claude Code session to fork. */
const mount = async ({ sourceReady = true, refuseTurn = false }: Case = {}) => {
  hosts += 1;
  const hostKey = `fork-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.availability", {
    harnesses: [probe("codex", "ready"), probe("claude", sourceReady ? "ready" : "needs-sign-in")],
    checkedAt: "2026-12-04T00:00:00.000Z",
  });
  bridge.answer("harness.models", () => new Promise(() => undefined));
  bridge.answer("dispatch", ({ command }: { readonly command: Command }) =>
    refuseTurn && Predicate.isTagged(command, "SendTurn")
      ? { ok: false, error: { code: "Unknown", message: "the Harness is busy" } }
      : { ok: true, value: { sequence: null } }
  );
  bridge.refuse("settings.get", { code: "Unsupported", message: "not in this test" });
  patchSessionUi(uiKey(hostKey, "new:app"), () => ({ draft: "Try the other parser" }));

  const source = SessionId.make("source");
  const view = hostView(hostKey);
  const models = hostModel([{ id: "app", sessions: [{ id: "source", state: "idle" }] }]);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...view,
        status: { ...view.status, capabilities: ["harness.availability", "session.fork"] },
      },
    ],
    hostModels: { [hostKey]: models },
    sessions: {
      [sessionKey(hostKey, source)]: {
        ...emptySessionModel,
        synchronized: true,
        session: models.sessions.get(source)?.session ?? null,
        turns: [
          {
            turn: turnWith({ id: TurnId.make("t1"), sessionId: source, status: "completed" }),
            items: [],
            live: new Map(),
            subagents: [],
          },
        ],
      },
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const started: Array<SessionId> = [];

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <NewSessionPage
          hostKey={hostKey}
          workspaceId={WorkspaceId.make("app")}
          onStarted={(id) => started.push(id)}
        />
      </TooltipProvider>
    </AppProvider>
  );

  await act(async () => {
    await drained();
  });

  return { screen, bridge, hostKey, started, store };
};

type Page = Awaited<ReturnType<typeof mount>>;

const chooseFork = async ({ screen }: Page) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId("harness-fork"));
    await drained();
  });
};

const chooseSource = async ({ screen }: Page) => {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Session to fork" }), {
      key: "ArrowDown",
    });
  });
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("option", { name: "source" }), { key: "Enter" });
    await drained();
  });
};

const send = ({ screen }: Page) => screen.getByRole("button", { name: "Send" });

test("Fork a turn before a source is chosen asks for one, never 'No harness ready'", async () => {
  const page = await mount();

  await chooseFork(page);

  expect(page.screen.getByTestId("model-picker").textContent).toBe("Choose a turn to fork");
  expect(send(page).hasAttribute("disabled")).toBe(true);
});

test("forking a session whose Harness needs sign-in can't be sent, and says why", async () => {
  const page = await mount({ sourceReady: false });

  await chooseFork(page);
  await chooseSource(page);

  expect(send(page).hasAttribute("disabled")).toBe(true);
  expect(page.screen.getByTestId("harness-setup").textContent).toContain("Claude Code");
});

test("a source that leaves the list can't be forked: Send waits for another", async () => {
  const page = await mount();

  await chooseFork(page);
  await chooseSource(page);
  expect(send(page).hasAttribute("disabled")).toBe(false);

  await act(async () => {
    page.store.setState({
      hostModels: { [page.hostKey]: hostModel([{ id: "app", sessions: [] }]) },
    });
    await drained();
  });

  expect(send(page).hasAttribute("disabled")).toBe(true);
});

test("a Turn picked on the page is forgotten when the page closes", async () => {
  const page = await mount();
  const key = forkPage(page.hostKey, "app");

  forkPicks.send(key, {
    type: "pick",
    sessionId: SessionId.make("source"),
    turnId: TurnId.make("t1"),
  });
  expect(forkPicks.get(key).value).toBe("picked");
  page.screen.unmount();

  expect(forkPicks.get(key).value).toBe("latest");
});

/** The draft each key's composer holds, read through the real hook. */
const DraftOf = ({ at }: { readonly at: string }) => (
  <span data-testid="draft">{useSessionUi(at).draft}</span>
);

test("a fork whose prompt is refused opens with the prompt still in its composer", async () => {
  const page = await mount({ refuseTurn: true });

  await chooseFork(page);
  await chooseSource(page);
  await act(async () => {
    fireEvent.click(send(page));
    await drained();
  });

  const forked = page.bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "ForkSession") ? [command.sessionId] : []
    );

  expect(forked).toHaveLength(1);
  expect(page.started).toEqual(forked);

  const draft = render(<DraftOf at={uiKey(page.hostKey, forked[0] ?? "")} />);

  expect(draft.getByTestId("draft").textContent).toBe("Try the other parser");
});

test("a fork whose prompt lands clears the page's draft and opens the fork", async () => {
  const page = await mount();

  await chooseFork(page);
  await chooseSource(page);
  await act(async () => {
    fireEvent.click(send(page));
    await drained();
  });

  const sent = page.bridge.sent("dispatch").map(({ command }) => command._tag);

  expect(sent).toEqual(["ForkSession", "SendTurn"]);
  expect(page.started).toHaveLength(1);
  // Opened before the Host's list folds it: it loads rather than reading as gone.
  expect(isStarting(page.hostKey, page.started[0] ?? "")).toBe(true);

  const draft = render(<DraftOf at={uiKey(page.hostKey, "new:app")} />);

  expect(draft.getByTestId("draft").textContent).toBe("");
});
