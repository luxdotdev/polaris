/**
 * Requests' two agent hand-offs (08-3, ADR 0145), kept per Agent Session outside the cards so a
 * remount (a new Send) never forgets one: asking for requests in an action store, and adding
 * tracing in its own machine; and the pure view of each card's button and line.
 */
import type { SessionId } from "@polaris/protocol";
import { type ActionState, createActionStore, createMachineStore } from "@polaris/view-state";
import { Data, Match, Option } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, type SnapshotFrom, types } from "xstate";
import {
  type Asked,
  askAgent,
  type SetupPlace,
  setUpTracing,
} from "../../../traces/ui/setup/actions.ts";
import { type RequestsSessionKey, sessionString } from "../../model/session.ts";

const asks = createActionStore<Asked, null>({ defect: () => null });

export type AskedKind = Asked["kind"];

export interface AskFacts {
  readonly state: ActionState;
  readonly asked: AskedKind | null;
}

const factsCache = new WeakMap<object, AskFacts>();

/** The ask's state and its last answer; one object per snapshot, so React sees it stable. */
const factsOf = (snapshot: ReturnType<typeof asks.get>): AskFacts => {
  const cached = factsCache.get(snapshot);

  if (cached !== undefined) return cached;

  const facts = {
    state: snapshot.value,
    asked: Option.getOrNull(snapshot.context.value)?.kind ?? null,
  };

  factsCache.set(snapshot, facts);

  return facts;
};

/** The session's ask now, outside React (the Tear model reads it). */
export const askFacts = (at: RequestsSessionKey): AskFacts => factsOf(asks.get(sessionString(at)));

export const useAsk = (at: RequestsSessionKey): AskFacts => {
  const key = sessionString(at);

  return useSyncExternalStore(asks.subscribe, () => factsOf(asks.get(key)));
};

export type AskLine = Data.TaggedEnum<{
  None: Record<never, never>;
  Asking: Record<never, never>;
  /** The shown session has it (`started: false`), or a new one beside it was started. */
  HandedOff: { readonly started: boolean };
  Waiting: Record<never, never>;
  Refused: Record<never, never>;
}>;

export const AskLine = Data.taggedEnum<AskLine>();

export interface AskView {
  readonly canAsk: boolean;
  readonly line: AskLine;
}

const answeredLine = (asked: AskedKind | null): AskLine =>
  Match.value(asked).pipe(
    Match.when("steered", () => AskLine.HandedOff({ started: false })),
    Match.when("sent", () => AskLine.HandedOff({ started: false })),
    Match.when("started", () => AskLine.HandedOff({ started: true })),
    Match.when("waiting", () => AskLine.Waiting()),
    Match.orElse(() => AskLine.Refused())
  );

/** The empty checkout's first action and the line under it. */
export const askViewOf = ({ state, asked }: AskFacts, hasSession: boolean): AskView => {
  const line = Match.value(state).pipe(
    Match.when("idle", () => AskLine.None()),
    Match.when("pending", () => AskLine.Asking()),
    Match.when("done", () => answeredLine(asked)),
    Match.when("failed", () => AskLine.Refused()),
    Match.exhaustive
  );

  return {
    canAsk: hasSession && !AskLine.$is("Asking")(line) && !AskLine.$is("HandedOff")(line),
    line,
  };
};

/** Hands the prompt to the shown session; a second ask while one is out never runs. */
export const runAsk = (
  at: RequestsSessionKey,
  place: SetupPlace,
  prompt: string,
  ask: typeof askAgent = askAgent
) => {
  // A click from a stale render: the session already has the request.
  if (!askViewOf(askFacts(at), true).canAsk) return Promise.resolve(Option.none());

  return asks.run(sessionString(at), async () => ({ ok: true, value: await ask(place, prompt) }));
};

export interface TracingContext {
  readonly sessionId: SessionId | null;
  readonly message: string | null;
}

const failed = ({ event }: { readonly event: { readonly message: string } }) => ({
  target: "failed" as const,
  context: { sessionId: null, message: event.message },
});

export const tracingMachine = createMachine({
  id: "requests-tracing-setup",
  schemas: {
    context: types<TracingContext>(),
    events: {
      install: types<Record<string, never>>(),
      installed: types<Record<string, never>>(),
      started: types<{ readonly sessionId: SessionId }>(),
      fail: types<{ readonly message: string }>(),
    },
  },
  context: { sessionId: null, message: null },
  initial: "idle",
  states: {
    idle: { on: { install: () => ({ target: "installing" }) } },
    installing: { on: { installed: () => ({ target: "starting" }), fail: failed } },
    starting: {
      on: {
        started: ({ event }) => ({
          target: "started",
          context: { sessionId: event.sessionId, message: null },
        }),
        fail: failed,
      },
    },
    started: { type: "final" },
    failed: {
      on: {
        install: () => ({ target: "installing", context: { sessionId: null, message: null } }),
      },
    },
  },
});

export type TracingSnapshot = SnapshotFrom<typeof tracingMachine>;

export type TracingState = TracingSnapshot["value"];

const setups = createMachineStore(tracingMachine);

/** The session's setup now, outside React. */
export const tracingSetup = (at: RequestsSessionKey): TracingSnapshot =>
  setups.get(sessionString(at));

export const useTracingSetup = (at: RequestsSessionKey): TracingSnapshot => {
  const key = sessionString(at);

  return useSyncExternalStore(setups.subscribe, () => setups.get(key));
};

/** Installs the skill and starts the session once per Agent Session; progress lands on its key. */
export const runTracingSetup = async (
  at: RequestsSessionKey,
  place: SetupPlace,
  setUp: typeof setUpTracing = setUpTracing
) => {
  const key = sessionString(at);

  if (!setups.send(key, { type: "install" })) return;

  await setUp(place, (progress) => {
    if (progress.kind === "starting") setups.send(key, { type: "installed" });
    else if (progress.kind === "started")
      setups.send(key, { type: "started", sessionId: progress.sessionId });
    else if (progress.kind === "failed")
      setups.send(key, { type: "fail", message: progress.message });
  });
};

/** The no-spans card's button: offered before a setup and after one that failed. */
export const canSetUpTracing = (state: TracingState, hasPlace: boolean) =>
  hasPlace && (state === "idle" || state === "failed");

/** Tests share the stores. */
export const resetHandoffs = () => {
  asks.clear();
  setups.clear();
};
