/**
 * Setup's two agent actions, "Set up tracing" and "Ask an agent to make this change", as one
 * machine per shown Agent Session (15-5, 08-3, ADR 0145): one runs at a time, a new one clears the
 * last one's line, a task that throws ends it, and the record outlives the card. Requests'
 * no-spans card runs the same setup on the same key, and a started setup is never run again.
 */
import type { AgentSession, SessionId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, type EventFromLogic, types } from "xstate";
import { askRoute } from "../../model/agentSetup.ts";
import type { Asked } from "./actions.ts";
import { type SetupAgentInput, setupAgentViewOf } from "./agentView.ts";

/** What an ask ended with: the route it took, or a task that threw. */
export type AskOutcome = Asked | { readonly kind: "failed"; readonly message: string };

export type SetUpOutcome =
  | { readonly kind: "started"; readonly sessionId: SessionId }
  | { readonly kind: "failed"; readonly message: string; readonly fix: string | null };

export type LastAction =
  | { readonly by: "ask"; readonly outcome: AskOutcome }
  | { readonly by: "setUp"; readonly outcome: SetUpOutcome };

interface Context {
  /** Fences each reply to the action that asked for it; 0 before the first. */
  readonly attempt: number;
  /** The last action's outcome, until the next action starts. */
  readonly last: LastAction | null;
  /** The agent session a setup started; once set, setup is never offered again. */
  readonly tracing: SessionId | null;
}

const START: Context = { attempt: 0, last: null, tracing: null };

const begin =
  (target: "asking" | "installing") =>
  ({ context }: { readonly context: Context }) => ({
    target,
    context: { ...context, attempt: context.attempt + 1, last: null },
  });

const ended = (context: Context, last: LastAction) => ({
  target: "idle" as const,
  context: {
    ...context,
    last,
    tracing:
      last.by === "setUp" && last.outcome.kind === "started"
        ? last.outcome.sessionId
        : context.tracing,
  },
});

export const setupAgentMachine = createMachine({
  id: "setupAgent",
  schemas: {
    context: types<Context>(),
    events: {
      ask: types<Record<string, never>>(),
      setUp: types<Record<string, never>>(),
      asked: types<{ readonly attempt: number; readonly outcome: AskOutcome }>(),
      installed: types<{ readonly attempt: number }>(),
      setUpEnded: types<{ readonly attempt: number; readonly outcome: SetUpOutcome }>(),
    },
  },
  context: START,
  initial: "idle",
  states: {
    idle: {
      on: {
        ask: begin("asking"),
        setUp: (args) => (args.context.tracing === null ? begin("installing")(args) : undefined),
      },
    },
    asking: {
      on: {
        asked: ({ context, event }) =>
          event.attempt === context.attempt
            ? ended(context, { by: "ask", outcome: event.outcome })
            : undefined,
      },
    },
    installing: {
      on: {
        installed: ({ context, event }) =>
          event.attempt === context.attempt ? { target: "starting" as const } : undefined,
        setUpEnded: ({ context, event }) =>
          event.attempt === context.attempt && event.outcome.kind === "failed"
            ? ended(context, { by: "setUp", outcome: event.outcome })
            : undefined,
      },
    },
    starting: {
      on: {
        setUpEnded: ({ context, event }) =>
          event.attempt === context.attempt
            ? ended(context, { by: "setUp", outcome: event.outcome })
            : undefined,
      },
    },
  },
});

export type SetupAgentSnapshot = ReturnType<typeof setupAgentMachine.resolveState>;

export type SetupAgentEvent = EventFromLogic<typeof setupAgentMachine>;

const agents = createMachineStore(setupAgentMachine);

export const setupAgentKey = (hostKey: string, sessionId: string) => `${hostKey}\u0000${sessionId}`;

export const useSetupAgent = (key: string): SetupAgentSnapshot =>
  useSyncExternalStore(agents.subscribe, () => agents.get(key));

export const setupAgent = (key: string): SetupAgentSnapshot => agents.get(key);

/** The view's input from a snapshot and where an ask would route now. */
export const setupInputOf = (
  snapshot: SetupAgentSnapshot,
  route: ReturnType<typeof askRoute>
): SetupAgentInput => ({
  phase: snapshot.value,
  last: snapshot.context.last,
  tracing: snapshot.context.tracing,
  route,
});

/** The actions' view for the shown session; null while its feed hasn't arrived. */
export const useSetupAgentView = (hostKey: string, session: AgentSession | null) => {
  const key = setupAgentKey(hostKey, session?.id ?? "");
  const snapshot = useSetupAgent(key);

  return { key, view: setupAgentViewOf(setupInputOf(snapshot, askRoute(session?.state ?? null))) };
};

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** `task`'s answer, or `onThrow`'s when it rejects or throws before returning its promise. */
const settled = async <A>(task: () => Promise<A>, onThrow: (cause: unknown) => A): Promise<A> => {
  try {
    return await task();
  } catch (cause) {
    return onThrow(cause);
  }
};

/** Asks through `task` unless an action is already running for `key`. */
export const runAsk = async (key: string, task: () => Promise<Asked>): Promise<void> => {
  if (!agents.send(key, { type: "ask" })) return;
  const { attempt } = agents.get(key).context;

  const outcome = await settled(task, (cause): AskOutcome => ({
    kind: "failed",
    message: messageOf(cause),
  }));

  agents.send(key, { type: "asked", attempt, outcome });
};

export type Installed =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string; readonly fix: string | null };

export interface SetUpSteps {
  readonly install: () => Promise<Installed>;
  /** The new agent session's id, or null when it was refused (and toasted). */
  readonly start: () => Promise<SessionId | null>;
}

const NOT_STARTED = "The skill is installed, but the agent session didn't start";

const startOutcome = (sessionId: SessionId | null): SetUpOutcome =>
  sessionId === null
    ? { kind: "failed", message: NOT_STARTED, fix: null }
    : { kind: "started", sessionId };

/** Installs, then starts, unless an action is already running for `key`. */
export const runSetUp = async (key: string, steps: SetUpSteps): Promise<void> => {
  if (!agents.send(key, { type: "setUp" })) return;
  const { attempt } = agents.get(key).context;

  const failed = (cause: unknown): SetUpOutcome => ({
    kind: "failed",
    message: messageOf(cause),
    fix: null,
  });

  const installed = await settled(steps.install, (cause): Installed => ({
    ok: false,
    message: messageOf(cause),
    fix: null,
  }));

  if (!installed.ok) {
    const { message, fix } = installed;

    agents.send(key, { type: "setUpEnded", attempt, outcome: { kind: "failed", message, fix } });

    return;
  }

  if (!agents.send(key, { type: "installed", attempt })) return;
  const outcome = await settled(async () => startOutcome(await steps.start()), failed);

  agents.send(key, { type: "setUpEnded", attempt, outcome });
};

/** A test's teardown. */
export const clearSetupAgents = () => agents.clear();
