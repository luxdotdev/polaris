/** The session's real composer in any footer state, for `composerFooter.fit.smoke.testing.ts`. */
import "../../../styles.css";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  ContextUsage,
  type PermissionMode,
  SessionId,
  Subagent,
  SubagentId,
  TurnId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture, turnWith } from "../../../store/fixtures.testing.ts";
import { asPlain, type SessionData } from "../../../store/plain.ts";
import type { SessionModel, TurnView } from "../../../store/sessionModel.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { patchSessionUi, uiKey } from "../state.ts";
import { SessionComposer } from "./SessionComposer.tsx";

/** One footer: the agent chip's Harness, Model and marks, and what the right side says. */
export interface FooterState {
  readonly harness: "claude" | "codex" | "antigravity";
  readonly model: string;
  readonly effort: string | null;
  readonly fast: boolean;
  readonly daybreak: boolean;
  readonly running: number;
  readonly context: "low" | "full";
  readonly mode: PermissionMode;
  readonly draft: "none" | "saved" | "unsaved";
}

const query = new URLSearchParams(location.search);

Object.assign(document.documentElement.dataset, {
  theme: query.get("theme") ?? "dark",
  themeDark: "moonlit",
  density: query.get("density") ?? "balanced",
  platform: "darwin",
});

const HOST = "local";

const sessionId = SessionId.make("s1");

const turnId = TurnId.make("t1");

const at = "2026-10-01T00:00:00.000Z";

const listed = (id: string, name: string, gate: "mythos" | null) => ({
  id,
  name,
  description: null,
  efforts: ["low", "medium", "high"],
  defaultEffort: null,
  isDefault: false,
  security: gate !== null,
  gate,
  daybreak: id.startsWith("gpt-6") ? ("available" as const) : null,
});

const bridge = installFakeBridge();

bridge.answer("harness.models", ({ harness }) => ({
  ok: true,
  value: {
    harness,
    models: [
      listed("claude-mythos-5-2", "Mythos 5.2", "mythos"),
      listed("haiku", "Haiku", null),
      listed("gpt-6-sol", "GPT-6 Sol", null),
    ],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    steersAttachments: false,
    stopsSubagents: true,
    access: { daybreak: "granted", cvp: "granted" },
    fetchedAt: at,
  },
}));

const subagent = (n: number) => ({
  subagent: new Subagent({
    id: SubagentId.make(`sub-${n}`),
    sessionId,
    turnId,
    parentItemId: `sub-${n}`,
    title: `Read module ${n}`,
    agent: "Explore",
    model: null,
    background: true,
    status: "working",
    startedAt: at,
    endedAt: null,
  }),
  items: [],
  live: new Map(),
});

const CONTEXT = {
  low: { usedTokens: 172_000, windowTokens: null },
  full: { usedTokens: 910_000, windowTokens: 1_000_000 },
};

const sessionOf = (state: FooterState): SessionData => ({
  ...asPlain(sessionFixture),
  state: "working",
  harness: state.harness,
  model: state.model,
  effort: state.effort,
  serviceTier: state.fast ? "priority" : null,
  daybreak: state.daybreak,
  permissionMode: state.mode,
  contextUsage: asPlain(new ContextUsage(CONTEXT[state.context])),
});

const outbox = { steer: () => {}, queue: () => {}, retry: () => {}, edit: () => {} };

const view = hostView(HOST);

const store = createStore<AppState>(() => ({
  ...initialState,
  hosts: [
    {
      ...view,
      status: { ...view.status, capabilities: ["session.subagents", "session.daybreak"] },
    },
  ],
  hostModels: {
    [HOST]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "working" }] }]),
  },
}));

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

const Footer = ({ state }: { readonly state: FooterState }) => {
  const session = sessionOf(state);

  const turn: TurnView = {
    turn: turnWith({ id: turnId, index: 0, status: "working" }),
    items: [],
    live: new Map(),
    subagents: Array.from({ length: state.running }, (_, n) => subagent(n)),
  };

  const model: SessionModel = {
    // SAFETY: any positive sequence stands for a synchronized feed here.
    sequence: 1 as SessionModel["sequence"],
    synchronized: true,
    session,
    turns: [turn],
    pendingApprovals: [],
  };

  return (
    <AppProvider value={app}>
      <TooltipProvider>
        <SessionComposer
          hostKey={HOST}
          uiKey={uiKey(HOST, sessionId)}
          harness={state.harness}
          session={session}
          model={model}
          branch={undefined}
          outbox={outbox}
        />
      </TooltipProvider>
    </AppProvider>
  );
};

const mount = document.getElementById("root")!;

mount.className = "bg-surface-base w-fit pt-4";

mount.dataset["testid"] = "pane";

const root = createRoot(mount);

Object.assign(window, {
  /** Draws one state; the composer itself is `width` wide, inside its own padding. */
  __show: (state: FooterState) => {
    patchSessionUi(uiKey(HOST, sessionId), () => ({
      draft: state.draft === "none" ? "" : "Then the retries",
      draftStatus: state.draft === "none" ? null : state.draft,
    }));
    flushSync(() => root.render(<Footer state={state} />));
  },
  __width: (width: number) => {
    const composer = document.querySelector<HTMLElement>('[data-slot="composer"]')!;

    composer.style.width = `${width}px`;
  },
});
