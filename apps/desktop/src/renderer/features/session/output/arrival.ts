/**
 * Which Turn the closed rail watches live (10-3), as an XState decider: a Turn already over when
 * the rail arrives on a session is the baseline and opens nothing; one it saw working, or one
 * started since, is live. The baseline is fixed once the feed is synchronized, reconnects too.
 */
import { Schema } from "effect";
import { createMachine, initialTransition, transition, types } from "xstate";

const standard = Schema.toStandardSchemaV1;

/** The session's latest Turn as the feed shows it now; null before its first. */
const Latest = Schema.NullOr(Schema.Struct({ id: Schema.String, working: Schema.Boolean }));

export const arrivalEventSchemas = {
  /** What the session's feed shows on this render. */
  seen: standard(Schema.Struct({ synchronized: Schema.Boolean, latest: Latest })),
};

export type ArrivalEvent = { readonly type: "seen" } & (typeof arrivalEventSchemas)["seen"]["Type"];

interface Context {
  /** The Turn already over at arrival; null when there was none, or it was working. */
  readonly baseline: string | null;
  /** The latest Turn seen working before the feed caught up: it ran while the rail showed. */
  readonly sawWorking: string | null;
}

const HANDLED = {};

export const arrivalMachine = createMachine({
  id: "outputRailArrival",
  schemas: { context: types<Context>(), events: arrivalEventSchemas },
  context: { baseline: null, sawWorking: null },
  initial: "arriving",
  states: {
    /** The feed isn't synchronized yet: what it shows may be cached. */
    arriving: {
      on: {
        seen: ({ context, event }) => {
          const { latest } = event;

          if (!event.synchronized)
            return latest?.working === true && context.sawWorking !== latest.id
              ? { context: { ...context, sawWorking: latest.id } }
              : HANDLED;
          const over = latest !== null && !latest.working && latest.id !== context.sawWorking;

          return { target: "watching", context: { ...context, baseline: over ? latest.id : null } };
        },
      },
    },
    /** The baseline is fixed: every later Turn is live. */
    watching: {},
  },
});

export type ArrivalSnapshot = ReturnType<typeof arrivalMachine.resolveState>;

export const ARRIVING: ArrivalSnapshot = initialTransition(arrivalMachine)[0];

export const stepArrival = (snapshot: ArrivalSnapshot, event: ArrivalEvent): ArrivalSnapshot =>
  transition(arrivalMachine, snapshot, event)[0];

/** The latest Turn if it runs while the rail shows; null before the baseline is fixed. */
export const liveTurn = (snapshot: ArrivalSnapshot, latest: string | null): string | null =>
  snapshot.value !== "watching" || latest === null || latest === snapshot.context.baseline
    ? null
    : latest;
