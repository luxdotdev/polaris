/**
 * Requests' two agent hand-offs (08-3, ADR 0145), kept per Agent Session outside the cards so a
 * remount (a new Send) never forgets one: asking for requests in an action store, and adding
 * tracing in Traces' setup machine on the same key; and the pure view of the ask card.
 */
import { type ActionState, createActionStore } from "@polaris/view-state";
import { Data, Match, Option } from "effect";
import { useSyncExternalStore } from "react";
import { type Asked, askAgent, type SetupPlace } from "../../../traces/ui/setup/actions.ts";
import { clearSetupAgents } from "../../../traces/ui/setup/agentActions.ts";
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

/** Tests share the stores. */
export const resetHandoffs = () => {
  asks.clear();
  clearSetupAgents();
};
