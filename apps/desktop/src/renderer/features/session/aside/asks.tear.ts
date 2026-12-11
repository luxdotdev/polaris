/**
 * Asking in the Aside (09-9) under interleavings: asks while away, answering or asking, the
 * host's replies (taken, refused, thrown) in any order, and the entry reaching the feed first.
 */
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  SessionId,
} from "@polaris/protocol";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import type { SessionAside } from "../../../store/sessionAsides.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { uiKey } from "../state.ts";
import { askAside, askingOf, asks } from "./requests.ts";
import { asideViewOf } from "./view.ts";

const sessionId = SessionId.make("s1");

const at = "2026-12-11T10:00:00.000Z";

type Reply = "taken" | "refused" | "thrown";

interface Call {
  readonly entryId: string;
  settle: ((reply: Reply) => void) | null;
  reply: Reply | null;
  done: Promise<unknown>;
}

interface App {
  readonly hostKey: string;
  readonly calls: Call[];
  away: boolean;
  answering: boolean;
  /** Entry ids the feed shows, across the open Aside and cleared ones. */
  readonly shown: string[];
  cleared: number;
}

type Act =
  | { readonly op: "ask" }
  | { readonly op: "reply"; readonly index: number; readonly reply: Reply }
  | { readonly op: "show"; readonly index: number }
  | { readonly op: "away" | "back" | "answer" | "answered" | "clear" };

interface Snap {
  readonly sent: number;
  readonly unanswered: number[];
  /** Calls the host took (or may still take) whose entry the feed doesn't show yet. */
  readonly unshown: number[];
  readonly asking: boolean;
}

const entry = (id: string) =>
  AsideEntry.make({
    id: AsideEntryId.make(id),
    question: "Why?",
    answer: "",
    answeredBy: AsideAnswerer.make({ harness: "claude-code", model: null }),
    status: "answered",
    error: null,
    askedAt: at,
    endedAt: at,
  });

const asidesOf = (app: App): ReadonlyArray<SessionAside> => [
  Aside.make({
    id: AsideId.make("a1"),
    sessionId,
    openedAt: at,
    clearedAt: app.cleared > 0 ? at : null,
    entries: app.shown.map(entry),
  }),
];

const keyOf = (app: App) => uiKey(app.hostKey, sessionId);

const viewOf = (app: App) =>
  asideViewOf({
    away: app.away ? "Reconnecting to studio" : null,
    capable: true,
    answering: app.answering,
    asking: askingOf(asks.get(keyOf(app)), asidesOf(app)),
    viewing: "open",
    refusal: false,
  });

let trial = 0;

const OK = (entryId: string): Result<RequestOutput<"aside.ask">> => ({
  ok: true,
  value: { asideId: "a1", entryId },
});

const answerer = (app: App) => () => {
  const call: Call = {
    entryId: `e${app.calls.length}`,
    settle: null,
    reply: null,
    done: Promise.resolve(),
  };

  app.calls.push(call);

  return new Promise<Result<RequestOutput<"aside.ask">>>((resolve, reject) => {
    call.settle = (reply) => {
      if (reply === "thrown") reject(new Error("The bridge went away"));
      else
        resolve(
          reply === "taken" ? OK(call.entryId) : { ok: false, error: { code: "X", message: "no" } }
        );
    };
  });
};

const asides = host<App, Act, null, Snap>({
  open() {
    asks.clear();

    const app: App = {
      hostKey: `asks-tear-${++trial}`,
      calls: [],
      away: false,
      answering: false,
      shown: [],
      cleared: 0,
    };

    installFakeBridge().answer("aside.ask", answerer(app));

    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "ask": {
        const target = { hostKey: app.hostKey, sessionId, hostLabel: "studio" };
        const before = app.calls.length;
        const done = askAside(target, "Why?", viewOf(app).composer);

        await Promise.resolve();
        const call = app.calls[before];

        if (call !== undefined) call.done = done;
        break;
      }

      case "reply": {
        const call = app.calls[a.index]!;

        call.settle?.(a.reply);
        call.settle = null;
        call.reply = a.reply;
        await call.done;
        break;
      }

      case "show":
        app.shown.push(app.calls[a.index]!.entryId);
        break;
      case "away":
        app.away = true;
        break;
      case "back":
        app.away = false;
        break;
      case "answer":
        app.answering = true;
        break;
      case "answered":
        app.answering = false;
        break;
      case "clear":
        app.cleared++;
        break;
    }

    return null;
  },
  observe: (app) => ({
    sent: app.calls.length,
    unanswered: app.calls.flatMap((c, i) => (c.settle === null ? [] : [i])),
    unshown: app.calls.flatMap((c, i) =>
      app.shown.includes(c.entryId) || (c.reply !== null && c.reply !== "taken") ? [] : [i]
    ),
    asking: askingOf(asks.get(keyOf(app)), asidesOf(app)),
  }),
  async close(app) {
    for (const call of app.calls) {
      call.settle?.("refused");
      await call.done;
    }

    asks.clear();
    standInBridge(null);
  },
});

interface State {
  sent: number;
  away: boolean;
  answering: boolean;
  /** The last reply's entry when taken; null when refused, thrown or not yet replied. */
  taken: string | null;
  pending: boolean;
  shown: string[];
}

export default test<Act, State, { asides: typeof asides }>({
  id: "session-aside-asks",
  maxSteps: 16,
  hosts: { asides },
  state: () => ({
    sent: 0,
    away: false,
    answering: false,
    taken: null,
    pending: false,
    shown: [],
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.asides;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "ask" }, 4),
      choice<Act>({ op: w.state.away ? "back" : "away" }),
      choice<Act>({ op: w.state.answering ? "answered" : "answer" }),
      choice<Act>({ op: "clear" }),
    ];

    for (const index of snap.unanswered)
      for (const reply of ["taken", "refused", "thrown"] as const)
        out.push(choice<Act>({ op: "reply", index, reply }, 2));

    // The host's AsideAsked may reach the feed before or after its reply.
    for (const index of snap.unshown) out.push(choice<Act>({ op: "show", index }, 2));

    return out;
  },
  act(w, a) {
    const s = w.state;
    const asking = s.pending || (s.taken !== null && !s.shown.includes(s.taken));

    if (a.op === "ask" && !s.away && !s.answering && !asking) {
      s.pending = true;
      s.sent++;
    } else if (a.op === "reply") {
      s.pending = false;
      s.taken = a.reply === "taken" ? `e${a.index}` : null;
    } else if (a.op === "show") s.shown.push(`e${a.index}`);
    else if (a.op === "away" || a.op === "back") s.away = a.op === "away";
    else if (a.op === "answer" || a.op === "answered") s.answering = a.op === "answer";

    w.hosts.asides.send(a);
  },
  check(w) {
    const snap = w.snapshots.asides;
    const s = w.state;

    assert(snap.unanswered.length <= 1, "one-ask-in-flight");
    expect(snap.sent, "an-ask-goes-only-from-ready").toEqual(s.sent);
    expect(snap.asking, "asking-until-refused-or-on-the-feed").toEqual(
      s.pending || (s.taken !== null && !s.shown.includes(s.taken))
    );
  },
});
