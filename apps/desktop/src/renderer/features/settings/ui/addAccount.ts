/**
 * Add account's flow (13-4) as a pure decider: closed, choosing a server, signing in, starting
 * again after a failed code, or cancelling. A sign-in that ends without a failure closes it, as
 * does an Account newly signed in. Its snapshot holds no server URL, code or token.
 */
import { Data } from "effect";
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { AccountSignInView } from "../../../../shared/accountsContract.ts";

interface Context {
  /** The flow a restart replaces; another one, or none with a failure, ends the restart. */
  readonly from: string | null;
  /** Accounts signed in at the last observation; one more means a sign-in finished. */
  readonly signedIn: number;
  /** The flow the feed showed last. */
  readonly flow: string | null;
  /** Where a refused Cancel puts the card back, judged against the feed's flow. */
  readonly back: "choosing" | "signingIn" | "restarting";
}

interface Observe {
  readonly flow: string | null;
  readonly failed: boolean;
  readonly signedIn: number;
}

/** Which sign-in runs, by its kind and expiry: never its server, code or link. */
export const flowOf = (signIn: AccountSignInView | null): string | null => {
  if (signIn === null) return null;

  return signIn.kind === "browser" ? "browser" : `device ${signIn.expiresAt}`;
};

type Phase = "closed" | "choosing" | "signingIn" | "restarting" | "cancelling";

/** Where an observation of the feed leaves each phase. */
const NEXT: Record<Phase, (context: Context, event: Observe) => Phase> = {
  closed: (_, e) => (e.flow === null ? "closed" : "signingIn"),
  choosing: (_, e) => (e.flow === null ? "choosing" : "signingIn"),
  signingIn: (_, e) => {
    if (e.flow !== null) return "signingIn";

    return e.failed ? "choosing" : "closed";
  },
  // Main cancels the old flow before it starts the new one: that gap is no finished sign-in.
  restarting: (c, e) => {
    if (e.flow === null) return e.failed ? "choosing" : "restarting";

    return e.flow === c.from ? "restarting" : "signingIn";
  },
  cancelling: (_, e) => (e.flow === null ? "closed" : "cancelling"),
};

const observed =
  (phase: Phase) =>
  ({ context, event }: { readonly context: Context; readonly event: Observe }) => {
    // An Account just signed in, with no sign-in left running: the card's work is done.
    const finished = event.flow === null && event.signedIn > context.signedIn;
    const target = finished && phase !== "closed" ? "closed" : NEXT[phase](context, event);

    return { target, context: { ...context, signedIn: event.signedIn, flow: event.flow } };
  };

const cancelFrom =
  (back: Context["back"]) =>
  ({ context }: { readonly context: Context }) => ({
    target: "cancelling" as const,
    context: { ...context, back },
  });

const START: Context = { from: null, signedIn: 0, flow: null, back: "signingIn" };

export const addAccountMachine = createMachine({
  id: "addAccount",
  schemas: {
    context: types<Context>(),
    events: {
      /** Add account, or Sign in again. */
      add: types<Record<string, never>>(),
      /** The accounts feed: the running flow, whether the last one failed, who is signed in. */
      observe: types<Observe>(),
      /** A start button while a sign-in runs: the code that failed is replaced. */
      start: types<{ readonly from: string | null }>(),
      cancel: types<Record<string, never>>(),
      /** Main refused the cancel: the sign-in still runs. */
      cancelRefused: types<Record<string, never>>(),
      /** Main refused the start: no new flow comes, so the card's controls come back. */
      startRefused: types<Record<string, never>>(),
    },
  },
  context: START,
  initial: "closed",
  states: {
    closed: { on: { add: { target: "choosing" }, observe: observed("closed") } },
    choosing: { on: { observe: observed("choosing"), cancel: { target: "closed" } } },
    signingIn: {
      on: {
        observe: observed("signingIn"),
        start: ({ context, event }) => ({
          target: "restarting",
          context: { ...context, from: event.from },
        }),
        cancel: cancelFrom("signingIn"),
      },
    },
    restarting: {
      on: {
        observe: observed("restarting"),
        cancel: cancelFrom("restarting"),
        startRefused: { target: "choosing" },
      },
    },
    cancelling: {
      on: {
        observe: observed("cancelling"),
        // Back where Cancel was pressed, as the feed now stands: a restart's gap stays one.
        cancelRefused: ({ context }) => ({
          target: NEXT[context.back](context, {
            flow: context.flow,
            failed: false,
            signedIn: context.signedIn,
          }),
        }),
        startRefused: ({ context }) => ({ context: { ...context, back: "choosing" as const } }),
      },
    },
  },
});

export type AddAccountSnapshot = ReturnType<typeof addAccountMachine.resolveState>;

export type AddAccountPhase = AddAccountSnapshot["value"];

export type AddAccountEvent = Parameters<typeof addAccountMachine.transition>[1];

const adds = createMachineStore(addAccountMachine);

/** One card per app, as the accounts feed is one per app. */
const KEY = "add";

export const useAddAccount = (): AddAccountPhase =>
  useSyncExternalStore(adds.subscribe, () => adds.get(KEY).value);

export const sendAddAccount = (event: AddAccountEvent) => adds.send(KEY, event);

/** The page unmounted: a sign-in still running reopens the card from the feed. */
export const forgetAddAccount = () => adds.forget(KEY);

/** A sign-in runs or is being replaced: its server is fixed, and Cancel is the way out. */
export const flowRunning = (phase: AddAccountPhase) =>
  phase === "signingIn" || phase === "restarting" || phase === "cancelling";

export type AccountLine = Data.TaggedEnum<{
  None: Record<never, never>;
  OwnServer: Record<never, never>;
  Waiting: Record<never, never>;
  Failed: { readonly message: string };
}>;

export const AccountLine = Data.taggedEnum<AccountLine>();

/** The card's one status line; the own-server note sits inside its choice, the rest under it. */
export const accountLineOf = (input: {
  readonly own: boolean;
  readonly signIn: AccountSignInView["kind"] | null;
  readonly failure: string | null;
}): AccountLine => {
  if (input.signIn === "browser") return AccountLine.Waiting();

  if (input.signIn === null && input.failure !== null)
    return AccountLine.Failed({ message: input.failure });

  return input.own && input.signIn === null ? AccountLine.OwnServer() : AccountLine.None();
};
