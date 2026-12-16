import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Schema } from "effect";
import { PlacementController } from "./controller.ts";
import { input } from "./fixtures.testing.ts";

// The client endpoint is down for the whole trial; the host endpoint always answers.
type Act = { op: "probe" } | { op: "run" };

const Reply = Schema.Struct({
  ok: Schema.Boolean,
  side: Schema.optional(Schema.String),
  state: Schema.String,
});

type Reply = typeof Reply.Type;

const decodeReply = Schema.decodeUnknownSync(Reply);

interface Snap {
  state: string;
  serving: string | null;
}

const placement = host<PlacementController, Act, Reply, Snap>({
  open: () => new PlacementController(),
  act: async (c, a) => {
    if (a.op === "probe") {
      await c.probe(async () => input());

      return { ok: true, state: String(c.state.value) };
    }

    try {
      const side = await c.run(async (t) => {
        await Promise.resolve();

        if (t.side === "client") throw new Error("client down");

        return t.side;
      }, new AbortController().signal);

      return { ok: true, side, state: String(c.state.value) };
    } catch {
      return { ok: false, state: String(c.state.value) };
    }
  },
  observe: (c) => ({
    state: String(c.state.value),
    serving: c.state.context.serving?.side ?? null,
  }),
});

interface State {
  probed: boolean;
}

export default test<Act, State, { placement: typeof placement }>({
  id: "prediction-placement",
  maxSteps: 10,
  concurrency: 2,
  hosts: { placement },
  state: () => ({ probed: false }),
  choices(w): Choice<Act>[] {
    return w.state.probed
      ? [choice<Act>({ op: "run" }, 3), choice<Act>({ op: "probe" })]
      : [choice<Act>({ op: "probe" })];
  },
  act(w, a) {
    if (a.op === "probe") w.state.probed = true;
    w.hosts.placement.send(a);
  },
  reply(_w, sent, value) {
    if (sent.action.op !== "run") return;
    const reply = decodeReply(value);

    if (reply.ok) assert(reply.side === "host", "served-by-host", JSON.stringify(reply));
  },
  check(w) {
    // Only the client ever fails, so a probed controller must still have the host to serve on.
    if (w.state.probed && w.snapshots.placement.state !== "probing")
      expect(w.snapshots.placement.state, "host-survives-client-failure").toEqual("serving");
  },
});
