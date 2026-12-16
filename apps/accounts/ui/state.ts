/**
 * Account Settings' state: what the account read gave, and each row action's step. A pure
 * reducer: a key that is Working takes no new ask, and signed out is final.
 */
import { Data, Match } from "effect";
import type { Account } from "./model.ts";

export type Load = Data.TaggedEnum<{
  Loading: Record<never, never>;
  Failed: Record<never, never>;
  /** No session, or this browser's sign-in was revoked. */
  SignedOut: Record<never, never>;
  Ready: { readonly account: Account };
}>;

export const Load = Data.taggedEnum<Load>();

/** One row action: Revoke, Remove, Sign out. */
export type Step = Data.TaggedEnum<{
  Idle: Record<never, never>;
  Confirming: Record<never, never>;
  Working: Record<never, never>;
  Refused: { readonly reason: string };
}>;

export const Step = Data.taggedEnum<Step>();

export interface State {
  readonly load: Load;
  readonly steps: ReadonlyMap<string, Step>;
  /** What the last finished action did, until the next one starts. */
  readonly notice: string | null;
}

export type Event = Data.TaggedEnum<{
  Loaded: { readonly account: Account };
  LoadFailed: Record<never, never>;
  SignedOut: Record<never, never>;
  Reload: Record<never, never>;
  Ask: { readonly key: string };
  Cancel: { readonly key: string };
  Start: { readonly key: string };
  Done: { readonly key: string; readonly notice: string };
  Refused: { readonly key: string; readonly reason: string };
}>;

export const Event = Data.taggedEnum<Event>();

export const initial: State = { load: Load.Loading(), steps: new Map(), notice: null };

export const stepOf = (state: State, key: string): Step => state.steps.get(key) ?? Step.Idle();

const isWorking = (step: Step) => Step.$is("Working")(step);

const withStep = (state: State, key: string, step: Step | undefined): State => {
  const steps = new Map(state.steps);

  if (step === undefined) steps.delete(key);
  else steps.set(key, step);

  return { ...state, steps };
};

/** Asking on one row closes every other row's confirm that isn't running. */
const ask = (state: State, key: string): State => {
  if (isWorking(stepOf(state, key))) return state;
  const steps = new Map([...state.steps].filter(([, step]) => isWorking(step)));

  steps.set(key, Step.Confirming());

  return { ...state, steps, notice: null };
};

const unlessWorking = (state: State, key: string, next: () => State) =>
  isWorking(stepOf(state, key)) ? state : next();

/** Signed out is final for this page: a read that lands late can't bring the account back. */
const signedOut = (state: State) => Load.$is("SignedOut")(state.load);

export const reduce = (state: State, event: Event): State =>
  Match.valueTags(event, {
    Loaded: ({ account }) =>
      signedOut(state) ? state : { ...state, load: Load.Ready({ account }) },
    LoadFailed: () => (signedOut(state) ? state : { ...state, load: Load.Failed() }),
    SignedOut: () => ({ load: Load.SignedOut(), steps: new Map(), notice: null }),
    Reload: () => (signedOut(state) ? state : { ...state, load: Load.Loading() }),
    Ask: ({ key }) => ask(state, key),
    Cancel: ({ key }) => unlessWorking(state, key, () => withStep(state, key, undefined)),
    Start: ({ key }) =>
      unlessWorking(state, key, () => ({ ...withStep(state, key, Step.Working()), notice: null })),
    Done: ({ key, notice }) => ({ ...withStep(state, key, undefined), notice }),
    Refused: ({ key, reason }) => withStep(state, key, Step.Refused({ reason })),
  });
