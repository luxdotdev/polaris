/**
 * The host page's Polaris Relay row as an XState v6 pure decider (ADR 0145, 06-16): checking →
 * shown | failed, shown → changing → shown. Every route the host answers re-seeds the relay
 * choice, and a read or change answers only for its own attempt. Snapshots are kept by Host.
 */
import { POLARIS_CLOUD_RELAY_URL } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";
import type { RelayRouteView } from "../../../shared/linkedDevicesContract.ts";

/** How many times a route that's on but not connected is read again before it says so. */
export const CONNECTING_POLLS = 30;

/** Whether a stored URL is the user's own relay rather than Polaris Cloud's; none is Cloud. */
export const isOwnRelay = (url: string | null): boolean =>
  url !== null && url !== POLARIS_CLOUD_RELAY_URL;

export interface RelayContext {
  /** The read or change an answer must carry to land; each new one moves it on. */
  readonly attempt: number;
  readonly route: RelayRouteView | null;
  readonly linked: number;
  readonly failure: string | null;
  /** The user's own relay is chosen instead of Polaris Cloud's. */
  readonly own: boolean;
  readonly draft: string;
  /** What `own` was before an optimistic "Use Polaris Cloud", restored on a refusal. */
  readonly ownBefore: boolean;
  /** Reads since the route was last seen connecting; past CONNECTING_POLLS it stops. */
  readonly polls: number;
}

export type RelayEvent =
  | { readonly type: "read" }
  | {
      readonly type: "answered";
      readonly attempt: number;
      readonly route: RelayRouteView;
      readonly linked: number | null;
    }
  | { readonly type: "failed"; readonly attempt: number; readonly message: string }
  | { readonly type: "poll" }
  | { readonly type: "own"; readonly own: boolean }
  | { readonly type: "draft"; readonly draft: string }
  | { readonly type: "change" }
  | { readonly type: "useCloud" }
  | { readonly type: "changed"; readonly attempt: number; readonly route: RelayRouteView }
  | { readonly type: "refused"; readonly attempt: number }
  | { readonly type: "leave" };

const fresh = (attempt: number): RelayContext => ({
  attempt,
  route: null,
  linked: 0,
  failure: null,
  own: false,
  draft: "",
  ownBefore: false,
  polls: 0,
});

/** The choice as the host stored it: its own relay's URL in the field, or Polaris Cloud. */
const seeded = (context: RelayContext, route: RelayRouteView): RelayContext => ({
  ...context,
  route,
  failure: null,
  own: isOwnRelay(route.url),
  draft: isOwnRelay(route.url) ? (route.url ?? "") : "",
});

const isConnecting = (route: RelayRouteView | null) => route?.state === "on" && !route.connected;

const mine = (context: RelayContext, event: { readonly attempt: number }) =>
  event.attempt === context.attempt;

const next = ({ context }: { readonly context: RelayContext }) => ({
  ...context,
  attempt: context.attempt + 1,
});

export const relayRouteMachine = createMachine({
  id: "relayRoute",
  schemas: {
    context: types<RelayContext>(),
    events: {
      read: types<Record<string, never>>(),
      answered: types<{
        readonly attempt: number;
        readonly route: RelayRouteView;
        readonly linked: number | null;
      }>(),
      failed: types<{ readonly attempt: number; readonly message: string }>(),
      poll: types<Record<string, never>>(),
      own: types<{ readonly own: boolean }>(),
      draft: types<{ readonly draft: string }>(),
      change: types<Record<string, never>>(),
      useCloud: types<Record<string, never>>(),
      changed: types<{ readonly attempt: number; readonly route: RelayRouteView }>(),
      refused: types<{ readonly attempt: number }>(),
      leave: types<Record<string, never>>(),
    },
  },
  context: fresh(0),
  initial: "checking",
  on: {
    // Leaving the page: whatever was asked, its answer is dropped and the next visit reads again.
    leave: ({ context }) => ({ target: ".checking", context: fresh(context.attempt + 1) }),
  },
  states: {
    checking: {
      on: {
        read: (args) => ({ target: "reading", context: next(args) }),
      },
    },
    reading: {
      on: {
        answered: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : {
                target: "shown",
                context: {
                  ...seeded(context, event.route),
                  linked: event.linked ?? context.linked,
                  polls: 0,
                },
              },
        failed: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "failed", context: { ...context, failure: event.message } },
      },
    },
    failed: {
      on: { read: (args) => ({ target: "reading", context: { ...next(args), failure: null } }) },
    },
    shown: {
      on: {
        // A read again while connecting; only CONNECTING_POLLS of them, then Check again.
        poll: ({ context }) =>
          !isConnecting(context.route) || context.polls >= CONNECTING_POLLS
            ? undefined
            : {
                target: "polling",
                context: { ...context, attempt: context.attempt + 1, polls: context.polls + 1 },
              },
        read: (args) =>
          isConnecting(args.context.route)
            ? { target: "polling", context: { ...next(args), polls: 0 } }
            : undefined,
        own: ({ context, event }) =>
          context.route?.state !== "off" ? undefined : { context: { ...context, own: event.own } },
        draft: ({ context, event }) =>
          context.route?.state !== "off"
            ? undefined
            : { context: { ...context, draft: event.draft } },
        change: (args) => ({
          target: "changing",
          context: { ...next(args), ownBefore: args.context.own },
        }),
        useCloud: (args) => ({
          target: "changing",
          context: { ...next(args), own: false, ownBefore: args.context.own },
        }),
      },
    },
    polling: {
      on: {
        answered: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "shown", context: seeded(context, event.route) },
        // A failed read again keeps the route on show; the next one may answer.
        failed: ({ context, event }) =>
          !mine(context, event) ? undefined : { target: "shown", context },
        // Turning it off or on supersedes the read in flight: its answer is dropped.
        change: (args) => ({
          target: "changing",
          context: { ...next(args), ownBefore: args.context.own },
        }),
      },
    },
    changing: {
      on: {
        changed: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "shown", context: { ...seeded(context, event.route), polls: 0 } },
        refused: ({ context, event }) =>
          !mine(context, event)
            ? undefined
            : { target: "shown", context: { ...context, own: context.ownBefore } },
      },
    },
  },
});

export type RelaySnapshot = ReturnType<typeof relayRouteMachine.resolveState>;

/** The row as it reads: one of these, decided only by the machine's snapshot. */
export type RelayRow =
  | { readonly kind: "checking" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "shown"; readonly busy: boolean; readonly stalled: boolean };

export const relayRowOf = (snapshot: RelaySnapshot): RelayRow => {
  const { context } = snapshot;

  if (snapshot.value === "failed") return { kind: "failed", message: context.failure ?? "" };

  if (context.route === null) return { kind: "checking" };

  return {
    kind: "shown",
    busy: snapshot.value === "changing",
    stalled: isConnecting(context.route) && context.polls >= CONNECTING_POLLS,
  };
};

export const relayRoutes = createMachineStore(relayRouteMachine);

/** Tests share this store. */
export const resetRelayRoutes = () => relayRoutes.clear();
