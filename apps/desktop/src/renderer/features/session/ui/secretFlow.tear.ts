/**
 * The Secret Request card (11-1) under interleavings: Save and Decline in one round, the Host's
 * replies in any order, and the request settling (the card's record forgotten) mid-save.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  clearSecretCards,
  declineSecret,
  editSecret,
  forgetSecretCard,
  saveSecret,
  secretCard,
  secretCardKey,
} from "./secretFlow.ts";

const KEY = secretCardKey({ sessionId: "s1", id: "r1" });

interface Call {
  readonly resolve: (failure: string | null) => void;
  done: Promise<void>;
}

interface App {
  readonly calls: Call[];
  provides: number;
  declines: number;
}

type Act =
  | { readonly op: "save" }
  | { readonly op: "decline" }
  | { readonly op: "edit" }
  | { readonly op: "settle" }
  | { readonly op: "reply"; readonly index: number; readonly failed: boolean };

interface Snap {
  readonly phase: string;
  readonly failure: string | null;
  readonly calls: number;
  readonly provides: number;
  readonly declines: number;
}

const FAILURE = "The Host couldn't store it.";

const save = (app: App) => {
  let call: Call | null = null;

  const done = saveSecret(KEY, "tskey-auth-kQ2x7", () => {
    app.provides++;

    return new Promise<string | null>((resolve) => {
      call = { resolve, done: Promise.resolve() };
    });
  });

  if (call === null) return;
  const asked: Call = call;
  asked.done = done;
  app.calls.push(asked);
};

const cards = host<App, Act, null, Snap>({
  open() {
    clearSecretCards();

    return { calls: [], provides: 0, declines: 0 };
  },
  async act(app, a) {
    switch (a.op) {
      case "save":
        save(app);
        break;
      case "decline":
        declineSecret(KEY, () => void app.declines++);
        break;
      case "edit":
        editSecret(KEY);
        break;
      case "settle":
        forgetSecretCard(KEY);
        break;
      case "reply": {
        const [call] = app.calls.splice(a.index, 1);

        call?.resolve(a.failed ? FAILURE : null);
        await call?.done;
        break;
      }
    }

    return null;
  },
  observe: (app) => {
    const snapshot = secretCard(KEY);

    return {
      phase: snapshot.value,
      failure: snapshot.context.failure,
      calls: app.calls.length,
      provides: app.provides,
      declines: app.declines,
    };
  },
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve(null);
      await call.done;
    }

    clearSecretCards();
  },
});

type Phase = "editing" | "saving" | "failed" | "saved" | "declined";

interface State {
  phase: Phase;
  /** The save whose reply counts; replies to a save before a settle count for nothing. */
  live: number | null;
  calls: number[];
  next: number;
  provides: number;
  declines: number;
}

const fresh = (s: State) => {
  s.phase = "editing";
  s.live = null;
};

const replied = (s: State, call: number, failed: boolean) => {
  if (call !== s.live) return;
  s.live = null;
  s.phase = failed ? "failed" : "saved";
};

export default test<Act, State, { cards: typeof cards }>({
  id: "session-secret-card",
  maxSteps: 14,
  hosts: { cards },
  state: () => ({ phase: "editing", live: null, calls: [], next: 0, provides: 0, declines: 0 }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "save" }, 3),
      choice<Act>({ op: "decline" }, 2),
      choice<Act>({ op: "edit" }),
      choice<Act>({ op: "settle" }),
    ];

    for (let index = 0; index < w.snapshots.cards.calls; index++) {
      out.push(choice<Act>({ op: "reply", index, failed: false }, 2));
      out.push(choice<Act>({ op: "reply", index, failed: true }, 2));
    }

    return out;
  },
  act(w, a) {
    const s = w.state;

    if (a.op === "save" && (s.phase === "editing" || s.phase === "failed")) {
      s.phase = "saving";
      s.live = ++s.next;
      s.calls.push(s.live);
      s.provides++;
    } else if (a.op === "decline" && (s.phase === "editing" || s.phase === "failed")) {
      s.phase = "declined";
      s.declines++;
    } else if (a.op === "edit" && s.phase === "failed") s.phase = "editing";
    else if (a.op === "settle") fresh(s);
    else if (a.op === "reply") {
      const [call] = s.calls.splice(a.index, 1);

      if (call !== undefined) replied(s, call, a.failed);
    }

    w.hosts.cards.send(a);
  },
  check(w) {
    const snap = w.snapshots.cards;
    const s = w.state;

    expect(snap.provides, "a-save-is-sent-only-from-editing-or-failed").toEqual(s.provides);
    expect(snap.declines, "a-decline-is-sent-only-from-editing-or-failed").toEqual(s.declines);
    expect(snap.phase, "the-card-reads-its-own-last-reply").toEqual(s.phase);
    expect(snap.failure !== null, "a-failure-shows-exactly-in-failed").toEqual(
      s.phase === "failed"
    );
  },
});
