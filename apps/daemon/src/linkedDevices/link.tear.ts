import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { browser, relayFixture } from "./link.testing.ts";

type Action = "challenge" | "ready" | "add" | "remove" | "reconnect";

type State = { phase: "opening" | "auth" | "ready"; listed: boolean; atAuth: boolean };

type Snapshot = { connected: boolean; peers: readonly string[] | null };

const relay = host<ReturnType<typeof relayFixture>, Action, void, Snapshot>({
  open: relayFixture,
  async act(app, action) {
    if (action === "add" || action === "remove") app.feed(action === "add");
    else await app[action]();
  },
  observe: (app) => ({ connected: app.connected(), peers: app.frames().at(-1)?.peers ?? null }),
  close: (app) => app.stop(),
});

export default test<Action, State, { relay: typeof relay }>({
  id: "relay-peer-handoff",
  maxSteps: 18,
  hosts: { relay },
  state: () => ({ phase: "opening", listed: false, atAuth: false }),
  choices(w): Choice<Action>[] {
    const choices = [
      choice<Action>(w.state.listed ? "remove" : "add", 2),
      choice<Action>("reconnect"),
    ];

    if (w.state.phase === "opening") choices.push(choice<Action>("challenge", 4));

    if (w.state.phase === "auth") choices.push(choice<Action>("ready", 3));

    return choices;
  },
  act(w, action) {
    if (action === "challenge") {
      w.state.phase = "auth";
      w.state.atAuth = w.state.listed;
    } else if (action === "reconnect") w.state.phase = "opening";
    else if (action === "ready") w.state.phase = "ready";
    else w.state.listed = action === "add";
    w.hosts.relay.send(action);
  },
  check(w) {
    const { phase, atAuth, listed } = w.state;
    const visible = phase === "auth" ? atAuth : listed;
    const peers = visible ? [browser] : [];
    expect(w.snapshots.relay, "ready-has-the-latest-feed-on-every-socket").toEqual({
      connected: phase === "ready",
      peers: phase === "opening" ? null : peers,
    });
  },
});
