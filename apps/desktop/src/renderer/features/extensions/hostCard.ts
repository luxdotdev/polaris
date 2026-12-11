/**
 * Which card Settings → Extensions shows for a Host, as an XState statechart used as a pure
 * decider over its Connection State (ENG-1544, finding 06-10). `held` keeps the pairings card,
 * and the one-time reveal inside it, mounted through a reconnect blip; any other way out drops it.
 */
import { ConnectionState } from "@polaris/protocol";
import { Schema } from "effect";
import { createMachine, initialTransition, transition, types } from "xstate";

const standard = Schema.toStandardSchemaV1;

export const hostCardEventSchemas = {
  /** The Host's Connection State, and whether its Daemon pairs extensions. */
  connection: standard(Schema.Struct({ state: ConnectionState, capable: Schema.Boolean })),
};

const card = (id: string) => ({ id });

export const hostCardMachine = createMachine({
  id: "extensionsHostCard",
  schemas: { context: types<Record<string, never>>(), events: hostCardEventSchemas },
  context: {},
  initial: "notConnected",
  on: {
    connection: ({ event, value }) => {
      if (event.state === "connected") return { target: event.capable ? "#pairings" : "#tooOld" };

      const showing = value === "pairings" || value === "held";

      return { target: event.state === "reconnecting" && showing ? "#held" : "#notConnected" };
    },
  },
  states: {
    notConnected: card("notConnected"),
    tooOld: card("tooOld"),
    pairings: card("pairings"),
    held: card("held"),
  },
});

export type HostCardSnapshot = ReturnType<typeof hostCardMachine.resolveState>;

export type HostCard = HostCardSnapshot["value"];

export const HOST_CARD_START: HostCardSnapshot = initialTransition(hostCardMachine)[0];

/** The snapshot after the Host reads `state`; the same snapshot when the card doesn't change. */
export const hostCardAfter = (
  before: HostCardSnapshot,
  connection: { readonly state: ConnectionState; readonly capable: boolean }
): HostCardSnapshot => {
  const [next] = transition(hostCardMachine, before, { type: "connection", ...connection });

  return next.value === before.value ? before : next;
};
