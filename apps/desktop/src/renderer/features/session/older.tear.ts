/**
 * Older-Turn paging for two sessions under interleavings (10-2): loads, replies delivered in
 * any order across sessions, and a Snapshot replacing a session's model while its page is out.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId, TurnDetail, TurnId, TurnPage } from "@polaris/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Result } from "../../../shared/api.ts";
import { seq, turnWith } from "../../store/fixtures.testing.ts";
import { emptySessionModel, withOlderTurns } from "../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { loadOlder, olderPages } from "./older.ts";

const SESSIONS = ["a", "b"] as const;

type Session = (typeof SESSIONS)[number];

const HOST = "local";

const keyOf = (s: Session) => sessionKey(HOST, SessionId.make(s));

const pageOf = (s: Session, index: number, hasMore: boolean) =>
  TurnPage.make({
    turns: [
      TurnDetail.make({
        turn: turnWith({ id: TurnId.make(`${s}-${index}`), sessionId: SessionId.make(s), index }),
        items: [],
        subagents: [],
      }),
    ],
    sequence: seq(1),
    hasMore,
  });

interface Held {
  readonly s: Session;
  readonly beforeIndex: number;
  readonly resolve: (result: Result<TurnPage>) => void;
}

interface App {
  readonly store: StoreApi<AppState>;
  readonly held: Array<Held>;
}

type Act =
  | { readonly op: "load"; readonly s: Session; readonly how: "load" | "auto" }
  | { readonly op: "deliver"; readonly index: number; readonly ok: boolean; readonly end: boolean }
  | { readonly op: "snapshot"; readonly s: Session; readonly first: number };

interface Seen {
  readonly value: string;
  readonly first: number;
  readonly exhausted: number | null;
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

const pages = host<App, Act, null, Record<Session, Seen>>({
  open: () => {
    const held: Array<Held> = [];
    const bridge = installFakeBridge();

    bridge.answer(
      "session.turns",
      ({ sessionId, beforeIndex }) =>
        new Promise((resolve) => {
          // SAFETY: the model only asks for its two sessions.
          held.push({ s: sessionId as Session, beforeIndex, resolve });
        })
    );

    const store = createStore<AppState>(() => ({
      ...initialState,
      sessions: Object.fromEntries(
        SESSIONS.map((s) => [keyOf(s), withOlderTurns(emptySessionModel, pageOf(s, 40, true))])
      ),
    }));

    return { store, held };
  },
  async act(app, a) {
    if (a.op === "load") {
      const first = app.store.getState().sessions[keyOf(a.s)]?.turns[0]?.turn.index ?? 0;

      loadOlder(app.store, { hostKey: HOST, sessionId: SessionId.make(a.s), first }, a.how);
    } else if (a.op === "snapshot") {
      const model = withOlderTurns(emptySessionModel, pageOf(a.s, a.first, true));

      app.store.setState((st) => ({ sessions: { ...st.sessions, [keyOf(a.s)]: model } }));
    } else {
      const [h] = app.held.splice(a.index, 1);

      h?.resolve(
        a.ok
          ? { ok: true, value: pageOf(h.s, h.beforeIndex - 1, !a.end) }
          : { ok: false, error: { code: "NotConnected", message: "test" } }
      );
    }

    await settle();

    return null;
  },
  observe: (app) => {
    const seen = (s: Session): Seen => {
      const snapshot = olderPages.get(keyOf(s));

      return {
        value: String(snapshot.value),
        first: app.store.getState().sessions[keyOf(s)]?.turns[0]?.turn.index ?? -1,
        exhausted: snapshot.context.exhausted,
      };
    };

    return { a: seen("a"), b: seen("b") };
  },
  close() {
    olderPages.clear();
    standInBridge(null);
  },
});

interface Expected {
  value: "idle" | "loading" | "failed";
  first: number;
  exhausted: number | null;
}

interface State {
  sessions: Record<Session, Expected>;
  /** Pages out, in the order they were asked, with the first index each was asked before. */
  out: Array<{ readonly s: Session; readonly asked: number }>;
}

const fresh = (): Expected => ({ value: "idle", first: 40, exhausted: null });

const onReply = (e: Expected, asked: number, ok: boolean, end: boolean) => {
  // A reply for a model a Snapshot replaced, page or failure, leaves the new one's row offered.
  e.value = ok || e.first !== asked ? "idle" : "failed";

  // A page joins the model only while the model still starts where it was asked.
  if (!ok || e.first !== asked) return;
  e.first = asked - 1;

  if (end) e.exhausted = asked - 1;
};

export default test<Act, State, { pages: typeof pages }>({
  id: "older-turn-pages",
  maxSteps: 14,
  hosts: { pages },
  state: () => ({ sessions: { a: fresh(), b: fresh() }, out: [] }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];

    for (const s of SESSIONS) {
      out.push(choice<Act>({ op: "load", s, how: "load" }, 2));
      out.push(choice<Act>({ op: "load", s, how: "auto" }));
      out.push(choice<Act>({ op: "snapshot", s, first: 50 }));
    }

    w.state.out.forEach((_, index) => {
      out.push(choice<Act>({ op: "deliver", index, ok: true, end: false }, 2));
      out.push(choice<Act>({ op: "deliver", index, ok: true, end: true }));
      out.push(choice<Act>({ op: "deliver", index, ok: false, end: false }));
    });

    return out;
  },
  act(w, a) {
    if (a.op === "load") {
      const e = w.state.sessions[a.s];

      // A load while its page is out asks for nothing; after a failure only the user asks.
      if (e.value === "idle" || (e.value === "failed" && a.how === "load")) {
        e.value = "loading";
        w.state.out.push({ s: a.s, asked: e.first });
      }
    } else if (a.op === "snapshot") w.state.sessions[a.s].first = a.first;
    else {
      const [p] = w.state.out.splice(a.index, 1);

      if (p !== undefined) onReply(w.state.sessions[p.s], p.asked, a.ok, a.end);
    }

    w.hosts.pages.send(a);
  },
  check(w) {
    for (const s of SESSIONS) {
      const seen = w.snapshots.pages[s];
      const e = w.state.sessions[s];

      expect(seen.value, `${s}-paging-state-is-its-own`).toEqual(e.value);
      expect(seen.first, `${s}-a-page-joins-only-the-model-it-was-asked-for`).toEqual(e.first);
      expect(seen.exhausted, `${s}-history-ends-only-where-its-own-reply-said`).toEqual(
        e.exhausted
      );
    }
  },
});
