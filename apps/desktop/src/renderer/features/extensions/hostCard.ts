/**
 * Which card Settings → Extensions shows for a Host, as an XState statechart used as a pure
 * decider over its Connection State (ENG-1544, finding 06-10). `held` keeps the pairings card,
 * and the one-time reveal inside it, mounted through a reconnect blip to the same Daemon; a
 * different Daemon (hostId) or any other way out drops it (V-331).
 */
import { ConnectionState } from "@polaris/protocol";
import { Schema } from "effect";
import { createMachine, initialTransition, type StateValue, transition, types } from "xstate";

const standard = Schema.toStandardSchemaV1;

export const hostCardEventSchemas = {
  /** The Host's Connection State, whether its Daemon pairs extensions, and which Daemon it is. */
  connection: standard(
    Schema.Struct({
      state: ConnectionState,
      capable: Schema.Boolean,
      hostId: Schema.NullOr(Schema.String),
    })
  ),
};

/** The Daemon the pairings card was shown for, and a count that names each mount of it. */
export interface HostCardContext {
  readonly hostId: string | null;
  readonly mount: number;
}

const card = (id: string) => ({ id });

const showing = (value: StateValue) => value === "pairings" || value === "held";

export const hostCardMachine = createMachine({
  id: "extensionsHostCard",
  schemas: { context: types<HostCardContext>(), events: hostCardEventSchemas },
  context: { hostId: null, mount: 0 },
  initial: "notConnected",
  on: {
    connection: ({ context, event, value }) => {
      if (event.state === "reconnecting" && showing(value)) return { target: "#held" };

      if (event.state !== "connected") return { target: "#notConnected" };

      if (!event.capable) return { target: "#tooOld" };

      const sameDaemon =
        showing(value) && context.hostId !== null && context.hostId === event.hostId;

      return sameDaemon
        ? { target: "#pairings" }
        : { target: "#pairings", context: { hostId: event.hostId, mount: context.mount + 1 } };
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

/** The snapshot after the Host reads `connection`; the same snapshot when the card doesn't change. */
export const hostCardAfter = (
  before: HostCardSnapshot,
  connection: {
    readonly state: ConnectionState;
    readonly capable: boolean;
    readonly hostId: string | null;
  }
): HostCardSnapshot => {
  const [next] = transition(hostCardMachine, before, { type: "connection", ...connection });

  return next.value === before.value && next.context.mount === before.context.mount ? before : next;
};
