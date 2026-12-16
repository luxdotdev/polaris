/**
 * The release build's Link this iPhone gate (17-1) as a pure decider: nothing until the Keychain
 * and the shared store are read, then the link screen when no Host and no account is there, which
 * stays through "Linked this iPhone" and returns whenever the last Host goes.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data, Match } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, type EventFromLogic, type SnapshotFrom, types } from "xstate";

export interface GateContext {
  /** No Host linked and no account shared with this person: the app has nowhere to go. */
  readonly mustLink: boolean;
}

export const linkGateMachine = createMachine({
  id: "linkGate",
  schemas: {
    context: types<GateContext>(),
    events: {
      /** The stores as they are now: both read, and whether a link is needed. */
      stores: types<{ readonly loaded: boolean; readonly mustLink: boolean }>(),
      /** The link screen finished showing "Linked this iPhone". */
      linked: types<Record<string, never>>(),
      /** Left the link screen; only possible once there is somewhere else to go. */
      cancel: types<Record<string, never>>(),
    },
    emitted: {
      /** Coming back to the gate from the app: the routes on the stack belong to Hosts now gone. */
      home: types<Record<string, never>>(),
    },
  },
  context: { mustLink: false },
  initial: "loading",
  states: {
    loading: {
      on: {
        stores: ({ event }) =>
          event.loaded
            ? { target: event.mustLink ? "link" : "app", context: { mustLink: event.mustLink } }
            : {},
      },
    },
    link: {
      on: {
        stores: ({ event }) => (event.loaded ? { context: { mustLink: event.mustLink } } : {}),
        linked: { target: "app" },
        cancel: ({ context }) => (context.mustLink ? {} : { target: "app" }),
      },
    },
    app: {
      on: {
        stores: ({ event }, enq) => {
          if (!event.loaded || !event.mustLink) return { context: { mustLink: false } };
          enq.emit({ type: "home" });

          return { target: "link", context: { mustLink: true } };
        },
      },
    },
  },
});

export type GateEvent = EventFromLogic<typeof linkGateMachine>;

export type GateSnapshot = SnapshotFrom<typeof linkGateMachine>;

export type GateView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  /** `cancellable`: an account arrived meanwhile, so the app has somewhere else to go. */
  Link: { readonly cancellable: boolean };
  App: Record<never, never>;
}>;

export const GateView = Data.taggedEnum<GateView>();

export const gateViewOf = ({ value, context }: GateSnapshot): GateView =>
  Match.value(value).pipe(
    Match.when("loading", () => GateView.Loading()),
    Match.when("link", () => GateView.Link({ cancellable: !context.mustLink })),
    Match.when("app", () => GateView.App()),
    Match.exhaustive
  );

const gates = createMachineStore(linkGateMachine);

const KEY = "app";

/** Steps the gate; true when it came back from the app, so the stack goes back Home. */
export const stepGate = (event: GateEvent) =>
  gates.step(KEY, event).emitted.some((emitted) => emitted.type === "home");

export const useGate = (): GateView => gateViewOf(useSyncExternalStore(gates.subscribe, gateOf));

const gateOf = () => gates.get(KEY);

/** A test's teardown. */
export const resetGate = () => gates.clear();
