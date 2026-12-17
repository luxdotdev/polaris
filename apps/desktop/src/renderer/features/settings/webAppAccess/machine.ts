/**
 * The Web App access route on a host page as an XState v6 pure decider (ADR 0145): idle,
 * reading, turning on, waiting for the binding's passkey approval, or turning off. One request at a time: a switch drops the read in flight,
 * and an answer lands only for the request that is current. Kept by Host for the app's run.
 */
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";
import type {
  WebAppAccessView,
  WebAppAccountView,
} from "../../../../shared/webAppAccessContract.ts";
import type { Approval, Failure } from "./model.ts";

export interface WebAppContext {
  /** The request an answer must carry to land; each new one moves it on. */
  readonly attempt: number;
  /** The last route the host answered; null before the first. */
  readonly view: WebAppAccessView | null;
  /** A read answered on this visit: until then `view` is an earlier visit's. */
  readonly confirmed: boolean;
  readonly readFailure: string | null;
  /** Why turning on failed, until the next try or the route is seen on. */
  readonly failure: Failure | null;
  /** The Account chosen in the menu; null until the user chooses one. */
  readonly chosenId: string | null;
  /** Accounts the Account Server refused for want of a passkey, in this run. */
  readonly needsPasskey: ReadonlyArray<string>;
  /** The passkey approval a turn-on waits for in Account Settings; null when none does. */
  readonly approval: Approval | null;
}

type Attempted = { readonly attempt: number };

export type WebAppEvent =
  | { readonly type: "read" }
  | { readonly type: "poll" }
  | ({ readonly type: "answered"; readonly view: WebAppAccessView } & Attempted)
  | ({ readonly type: "readFailed"; readonly message: string } & Attempted)
  | { readonly type: "choose"; readonly accountId: string }
  | { readonly type: "turnOn" }
  | ({ readonly type: "turnOnFailed"; readonly failure: Failure } & Attempted)
  /** The Account Server wants this binding approved with a passkey first. */
  | ({ readonly type: "approve"; readonly approval: Approval } & Attempted)
  /** The user stopped waiting for the approval: nothing is bound. */
  | { readonly type: "cancel" }
  | { readonly type: "turnOff"; readonly binding: WebAppAccountView | null }
  /** A switch's answer: the route, or null for a refusal that toasted. */
  | ({ readonly type: "changed"; readonly view: WebAppAccessView | null } & Attempted)
  | { readonly type: "leave" };

const fresh: WebAppContext = {
  attempt: 0,
  view: null,
  confirmed: false,
  readFailure: null,
  failure: null,
  chosenId: null,
  needsPasskey: [],
  approval: null,
};

const mine = (context: WebAppContext, event: Attempted) => event.attempt === context.attempt;

const begin = (context: WebAppContext): WebAppContext => ({
  ...context,
  attempt: context.attempt + 1,
});

/** A route seen on clears an old failure and the passkey mark of the Account it is bound to. */
const kept = (context: WebAppContext, view: WebAppAccessView | null): WebAppContext => {
  if (view === null) return context;

  const on = view.state === "on";

  return {
    ...context,
    view,
    readFailure: null,
    failure: on ? null : context.failure,
    needsPasskey: on
      ? context.needsPasskey.filter((id) => id !== view.accountId)
      : context.needsPasskey,
  };
};

const settle = ({
  context,
  event,
}: {
  readonly context: WebAppContext;
  readonly event: Attempted & { readonly view: WebAppAccessView | null };
}) =>
  mine(context, event)
    ? { target: "idle" as const, context: kept({ ...context, approval: null }, event.view) }
    : undefined;

/** Turning on needs a confirmed route that is off and an Account the user chose. */
const turnOn = ({ context }: { readonly context: WebAppContext }) =>
  context.confirmed && context.view?.state === "off" && context.chosenId !== null
    ? { target: "turningOn" as const, context: { ...begin(context), failure: null } }
    : undefined;

/** A stale handler cannot turn off a binding other than the one its row named. */
const turnOff = ({
  context,
  event,
}: {
  readonly context: WebAppContext;
  readonly event: { readonly binding: WebAppAccountView | null };
}) =>
  context.confirmed &&
  context.view?.state === "on" &&
  event.binding !== null &&
  context.view.account === event.binding
    ? { target: "turningOff" as const, context: begin(context) }
    : undefined;

const choose =
  <T extends string>(target: T) =>
  ({
    context,
    event,
  }: {
    readonly context: WebAppContext;
    readonly event: { readonly accountId: string };
  }) => ({ target, context: { ...context, chosenId: event.accountId, failure: null } });

const unconfirm =
  <T extends string>(target: T) =>
  ({ context }: { readonly context: WebAppContext }) => ({
    target,
    context: { ...context, confirmed: false },
  });

/** Only a connecting poll may retain this visit's confirmation while it is in flight. */
const read = ({ context }: { readonly context: WebAppContext }) => ({
  target: "reading" as const,
  context: { ...begin(context), confirmed: false, readFailure: null },
});

const failTurnOn = ({
  context,
  event,
}: {
  readonly context: WebAppContext;
  readonly event: Attempted & { readonly failure: Failure };
}) =>
  mine(context, event)
    ? {
        target: "idle" as const,
        context: {
          ...context,
          approval: null,
          failure: event.failure,
          needsPasskey:
            event.failure.passkey && context.chosenId !== null
              ? [...new Set([...context.needsPasskey, context.chosenId])]
              : context.needsPasskey,
        },
      }
    : undefined;

export const webAppAccessMachine = createMachine({
  id: "webAppAccess",
  schemas: {
    context: types<WebAppContext>(),
    events: {
      read: types<Record<string, never>>(),
      poll: types<Record<string, never>>(),
      answered: types<Attempted & { readonly view: WebAppAccessView }>(),
      readFailed: types<Attempted & { readonly message: string }>(),
      choose: types<{ readonly accountId: string }>(),
      turnOn: types<Record<string, never>>(),
      turnOnFailed: types<Attempted & { readonly failure: Failure }>(),
      approve: types<Attempted & { readonly approval: Approval }>(),
      cancel: types<Record<string, never>>(),
      turnOff: types<{ readonly binding: WebAppAccountView | null }>(),
      changed: types<Attempted & { readonly view: WebAppAccessView | null }>(),
      leave: types<Record<string, never>>(),
    },
  },
  context: fresh,
  initial: "idle",
  states: {
    idle: {
      on: {
        read,
        poll: ({ context }) =>
          context.confirmed ? { target: "reading", context: begin(context) } : undefined,
        choose: choose("idle"),
        turnOn,
        turnOff,
        leave: unconfirm("idle"),
      },
    },
    reading: {
      on: {
        read,
        answered: ({ context, event }) =>
          mine(context, event)
            ? { target: "idle", context: { ...kept(context, event.view), confirmed: true } }
            : undefined,
        readFailed: ({ context, event }) =>
          mine(context, event)
            ? {
                target: "idle",
                context: { ...context, confirmed: false, readFailure: event.message },
              }
            : undefined,
        choose: choose("reading"),
        // A switch supersedes the read; it waits for this visit's first read to answer.
        turnOn,
        turnOff,
        leave: ({ context }) => ({
          target: "idle",
          context: { ...begin(context), confirmed: false },
        }),
      },
    },
    turningOn: {
      on: {
        changed: settle,
        turnOnFailed: failTurnOn,
        approve: ({ context, event }) =>
          mine(context, event)
            ? { target: "approving", context: { ...context, approval: event.approval } }
            : undefined,
        leave: unconfirm("turningOn"),
      },
    },
    // The same attempt waits for the approval; a cancel moves it on, so its answer is dropped.
    approving: {
      on: {
        changed: settle,
        turnOnFailed: failTurnOn,
        cancel: ({ context }) => ({
          target: "idle",
          context: { ...begin(context), approval: null, failure: null },
        }),
        leave: unconfirm("approving"),
      },
    },
    turningOff: { on: { changed: settle, leave: unconfirm("turningOff") } },
  },
});

export type WebAppSnapshot = ReturnType<typeof webAppAccessMachine.resolveState>;

/** The switch acts only on a route this visit confirmed, with no switch in flight. */
export const switchReady = (snapshot: WebAppSnapshot) =>
  snapshot.context.confirmed && (snapshot.value === "idle" || snapshot.value === "reading");

/** Idle on an unconfirmed route, as after a switch that settled while the page was away: read it. */
export const wantsRead = (snapshot: WebAppSnapshot) =>
  snapshot.value === "idle" && !snapshot.context.confirmed && snapshot.context.readFailure === null;

export const webAppAccessRoutes = createMachineStore(webAppAccessMachine);
