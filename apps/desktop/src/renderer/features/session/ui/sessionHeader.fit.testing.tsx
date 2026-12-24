/** The session's real header in any state, for `sessionHeader.fit.smoke.testing.ts`. */
import "../../../styles.css";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { BackgroundTask, type SessionState, Starter } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { SessionHeader } from "./SessionHeader.tsx";

export interface HeaderState {
  readonly harness: "claude" | "codex" | "antigravity";
  readonly state: SessionState;
  readonly waiting: boolean;
  readonly remote: boolean;
  readonly turn: number | null;
  readonly branch: string | null;
}

installFakeBridge();

Object.assign(document.documentElement.dataset, {
  theme: "dark",
  themeDark: "moonlit",
  density: "balanced",
  platform: "darwin",
});

const HOST = "local";

const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView(HOST)] }));

const app = {
  connection: {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  },
  navigation: createNavigation({ app: store, storage: null }),
  commands: createCommandRegistry({ platform: "mac" }),
};

const TASKS = ["tests", "types"].map(
  (id) => new BackgroundTask({ id, kind: "subagent", description: `Check the ${id}` })
);

const sessionOf = (state: HeaderState): SessionData => ({
  ...asPlain(sessionFixture),
  title: "Send a reminder for each overdue invoice",
  harness: state.harness,
  state: state.state,
  limitResetsAt: null,
  backgroundTasks: state.waiting ? TASKS.map(asPlain) : [],
  starter: state.remote
    ? Starter.cases.RemoteAgent.make({
        name: "Release helper",
        clientId: "https://agent.example/client.json",
      })
    : Starter.cases.User.make({}),
});

const root = createRoot(document.getElementById("root")!);

document.getElementById("root")!.className = "bg-surface-base";

Object.assign(window, {
  __show: (state: HeaderState, width: number) => {
    document.getElementById("root")!.style.width = `${width}px`;
    flushSync(() =>
      root.render(
        <AppProvider value={app}>
          <TooltipProvider>
            <SessionHeader
              hostKey={HOST}
              session={sessionOf(state)}
              harness={state.harness}
              turnNumber={state.turn}
              canFork
              onFork={() => undefined}
              branch={state.branch ?? undefined}
            />
          </TooltipProvider>
        </AppProvider>
      )
    );
  },
});
