/**
 * A Host's shared sessions under overlapping reads (14-6, ADR 0143): reconnects, a revoke's read
 * while the connection's own is out, the header asking again, and replies in any order.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { refreshSharedSessions, resetSharedSessions, sharedSessionsOf } from "./feeds.ts";

interface App {
  readonly hostKey: string;
  readonly replies: Array<((result: Result<ReadonlyArray<string>>) => void) | undefined>;
  epoch: number;
}

type Act =
  | { readonly op: "connect" }
  | { readonly op: "ask" }
  | { readonly op: "change" }
  | {
      readonly op: "reply";
      readonly index: number;
      readonly shared: boolean;
      readonly ok: boolean;
    };

interface Snap {
  readonly requests: number;
  readonly stored: string;
}

let trial = 0;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const shown = (entry: { readonly epoch: number; readonly ids: ReadonlySet<string> } | undefined) =>
  entry === undefined ? "none" : `${entry.epoch}:${[...entry.ids].join(",")}`;

const feed = host<App, Act, null, Snap>({
  open() {
    const bridge = installFakeBridge();
    const replies: App["replies"] = [];

    bridge.answer("sharing.sharedSessions", () => new Promise((resolve) => replies.push(resolve)));

    const app: App = { hostKey: `tear-feeds-${++trial}`, replies, epoch: 1 };

    // The header reads at the Host's first connection.
    void refreshSharedSessions(app.hostKey, 1);

    return app;
  },
  async act(app, a) {
    if (a.op === "connect") {
      app.epoch += 1;
      void refreshSharedSessions(app.hostKey, app.epoch);
    } else if (a.op === "ask") void refreshSharedSessions(app.hostKey, app.epoch);
    else if (a.op === "change") void refreshSharedSessions(app.hostKey);
    else {
      const resolve = app.replies[a.index];

      app.replies[a.index] = undefined;
      resolve?.(
        a.ok
          ? { ok: true, value: a.shared ? ["s1"] : [] }
          : { ok: false, error: { code: "Unavailable", message: "Host away" } }
      );
    }

    await settle();

    return null;
  },
  observe: (app) => ({
    requests: app.replies.length,
    stored: shown(sharedSessionsOf(app.hostKey)),
  }),
  close() {
    resetSharedSessions();
    standInBridge(null);
  },
});

interface State {
  epoch: number;
  /** The connection each read was sent at. */
  sent: number[];
  /** Reads not answered yet. */
  out: number[];
  /** Per connection, the newest read sent for it while still out. */
  loading: Record<number, number>;
  stored: string;
}

const send = (s: State, epoch: number) => {
  s.out.push(s.sent.length);
  s.loading[epoch] = s.sent.length;
  s.sent.push(epoch);
};

export default test<Act, State, { feed: typeof feed }>({
  id: "shared-sessions-reads",
  maxSteps: 12,
  hosts: { feed },
  state: () => ({ epoch: 1, sent: [1], out: [0], loading: { 1: 0 }, stored: "none" }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "connect" }, 1),
      choice<Act>({ op: "ask" }, 2),
      choice<Act>({ op: "change" }, 2),
    ];

    for (const index of w.state.out) {
      out.push(choice<Act>({ op: "reply", index, shared: true, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, shared: false, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, shared: true, ok: false }, 1));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;

    if (a.op === "connect") {
      s.epoch += 1;
      send(s, s.epoch);
    } else if (a.op === "ask") {
      // The header asking again joins a read for this connection still out.
      if (s.loading[s.epoch] === undefined) send(s, s.epoch);
    } else if (a.op === "change") send(s, s.epoch);
    else {
      s.out = s.out.filter((i) => i !== a.index);
      const at = s.sent[a.index] ?? 0;

      if (s.loading[at] === a.index) delete s.loading[at];

      // Only the newest read writes, at the connection it was sent for.
      if (a.ok && a.index === s.sent.length - 1) s.stored = `${at}:${a.shared ? "s1" : ""}`;
    }

    w.hosts.feed.send(a);
  },
  check(w) {
    const snap = w.snapshots.feed;

    expect(snap.requests, "one-read-per-connection-unless-a-change-asks-again").toEqual(
      w.state.sent.length
    );
    expect(snap.stored, "the-newest-read-stands-at-its-own-connection").toEqual(w.state.stored);
  },
});
