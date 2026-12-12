/**
 * The Remote agents route on a host page as an XState v6 pure decider (ADR 0145, 07-2): idle,
 * reading, turning on, or changing (disable, Grant, revoke). One request at a time: a change
 * drops the read in flight, and no read starts while a change is out. Kept by Host for the app's
 * run, so the last route answered outlives a disconnect.
 */
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";
import type { RemoteAgentsView } from "../../../../shared/remoteAgentsContract.ts";

export interface RouteContext {
  /** The request an answer must carry to land; each new one moves it on. */
  readonly attempt: number;
  /** The last route the host answered; null before the first. */
  readonly view: RemoteAgentsView | null;
  /** Why the last read failed, until a read answers. */
  readonly readFailure: string | null;
  /** Why turning on failed, until the next try or the route is seen on. */
  readonly failure: string | null;
  /** A read answered on this visit: until then `view` is an earlier visit's, and nothing is written from it. */
  readonly confirmed: boolean;
}

export type RouteEvent =
  | { readonly type: "read" }
  | { readonly type: "answered"; readonly attempt: number; readonly view: RemoteAgentsView }
  | { readonly type: "readFailed"; readonly attempt: number; readonly message: string }
  | { readonly type: "turnOn" }
  | { readonly type: "turnOnFailed"; readonly attempt: number; readonly message: string }
  | { readonly type: "change" }
  /** A change's or turn-on's answer: the route, or null for a refusal that toasted. */
  | { readonly type: "changed"; readonly attempt: number; readonly view: RemoteAgentsView | null }
  | { readonly type: "leave" };

const fresh: RouteContext = {
  attempt: 0,
  view: null,
  readFailure: null,
  failure: null,
  confirmed: false,
};

/** A route seen on clears an old turn-on failure: it can't resurface when the route turns off. */
const kept = (context: RouteContext, view: RemoteAgentsView | null): RouteContext =>
  view === null
    ? context
    : {
        ...context,
        view,
        readFailure: null,
        failure: view.state === "on" ? null : context.failure,
      };

const mine = (context: RouteContext, event: { readonly attempt: number }) =>
  event.attempt === context.attempt;

const begin = ({ context }: { readonly context: RouteContext }) => ({
  ...context,
  attempt: context.attempt + 1,
});

const settled = (target: "idle") => ({
  changed: ({
    context,
    event,
  }: {
    readonly context: RouteContext;
    readonly event: { readonly attempt: number; readonly view: RemoteAgentsView | null };
  }) => (!mine(context, event) ? undefined : { target, context: kept(context, event.view) }),
});

/** Leaving while a request is out: its answer still lands, but the next visit reads first. */
const unconfirm =
  <T extends string>(target: T) =>
  ({ context }: { readonly context: RouteContext }) => ({
    target,
    context: { ...context, confirmed: false },
  });

/** Turning on a route already on is nothing to do. */
const turnOn = (args: { readonly context: RouteContext }) =>
  args.context.view?.state === "on"
    ? undefined
    : { target: "turningOn" as const, context: { ...begin(args), failure: null } };

export const remoteAgentsMachine = createMachine({
  id: "remoteAgents",
  schemas: {
    context: types<RouteContext>(),
    events: {
      read: types<Record<string, never>>(),
      answered: types<{ readonly attempt: number; readonly view: RemoteAgentsView }>(),
      readFailed: types<{ readonly attempt: number; readonly message: string }>(),
      turnOn: types<Record<string, never>>(),
      turnOnFailed: types<{ readonly attempt: number; readonly message: string }>(),
      change: types<Record<string, never>>(),
      changed: types<{ readonly attempt: number; readonly view: RemoteAgentsView | null }>(),
      leave: types<Record<string, never>>(),
    },
  },
  context: fresh,
  initial: "idle",
  states: {
    idle: {
      on: {
        // A read in flight shows Checking, not the last one's failure.
        read: (args) => ({ target: "reading", context: { ...begin(args), readFailure: null } }),
        turnOn,
        change: (args) =>
          args.context.confirmed ? { target: "changing", context: begin(args) } : undefined,
        leave: ({ context }) => ({ target: "idle", context: { ...context, confirmed: false } }),
      },
    },
    reading: {
      on: {
        answered: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "idle", context: { ...kept(context, event.view), confirmed: true } },
        readFailed: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "idle", context: { ...context, readFailure: event.message } },
        // A switch or a Grant change supersedes the read: its answer, sent before, is dropped.
        // A change waits for this visit's first read, so it is never built from an older view (V-341).
        turnOn,
        change: (args) =>
          args.context.confirmed ? { target: "changing", context: begin(args) } : undefined,
        leave: (args) => ({ target: "idle", context: { ...begin(args), confirmed: false } }),
      },
    },
    turningOn: {
      on: {
        ...settled("idle"),
        leave: unconfirm("turningOn"),
        turnOnFailed: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "idle", context: { ...context, failure: event.message } },
      },
    },
    changing: { on: { ...settled("idle"), leave: unconfirm("changing") } },
  },
});

export type RouteSnapshot = ReturnType<typeof remoteAgentsMachine.resolveState>;

export const remoteAgentRoutes = createMachineStore(remoteAgentsMachine);
