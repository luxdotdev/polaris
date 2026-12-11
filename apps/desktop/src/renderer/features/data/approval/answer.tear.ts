/**
 * Interleaving model (ADR 0143) for answering Data Source Approvals (03-10): two requests answered
 * from the card, for the user (the card's effect and the settler) and from the inbox, with replies
 * in any order and a request that resolves while an answer is in flight.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { type ApprovalRequest, TurnId } from "@polaris/protocol";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { Decisions } from "../../../commands.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { decide } from "../../needs-you/respond.ts";
import { FIXTURE_SESSIONS, fixtureDataApproval } from "../preview/fixtures.ts";
import {
  type Answer,
  approvalAnswers,
  approvalCardInput,
  ApprovalCardView,
  approvalCardViewOf,
} from "./answer.ts";
import { clearDecisions, forgetAnswersExcept } from "./decide.ts";

const HOST = "local";

const NAMES = ["a", "b"] as const;

type Name = (typeof NAMES)[number];

const REQUESTS: Record<Name, ApprovalRequest> = {
  a: fixtureDataApproval(FIXTURE_SESSIONS.backfill.id, TurnId.make("turn-a"), undefined, {
    id: "r-tear-a",
  }),
  b: fixtureDataApproval(FIXTURE_SESSIONS.overdue.id, TurnId.make("turn-b"), undefined, {
    id: "r-tear-b",
  }),
};

const keyOf = (name: Name) => hostApprovalKey(HOST, REQUESTS[name]);

const nameOf = (requestId: string): Name => (requestId === "r-tear-a" ? "a" : "b");

type Path = "card" | "auto" | "inbox";

type Outcome = "ok" | "refused" | "throw";

type Act =
  | { readonly op: "answer"; readonly name: Name; readonly path: Path; readonly answer: Answer }
  | { readonly op: "reply"; readonly index: number; readonly outcome: Outcome }
  | { readonly op: "resolve"; readonly name: Name };

/** A RespondToApproval the fake bridge holds until a reply answers it. */
interface Call {
  readonly name: Name;
  readonly reply: (outcome: Outcome) => void;
}

interface App {
  readonly calls: Call[];
  readonly decided: Promise<unknown>[];
  readonly resolved: Set<Name>;
}

type Reply =
  | { readonly kind: "answered"; readonly name: Name; readonly path: Path; readonly sent: boolean }
  | { readonly kind: "replied"; readonly name: Name; readonly ok: boolean }
  | { readonly kind: "other"; readonly act: Act };

interface Snap {
  readonly inFlight: number;
  readonly inFlightPer: Readonly<Record<Name, number>>;
  readonly states: Readonly<Record<Name, { readonly state: string; readonly line: string | null }>>;
}

const decisionOf = (answer: Answer) =>
  answer === "approved"
    ? Decisions.Allow({ remember: true, dataScope: "target" })
    : Decisions.Deny({ reason: null });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The fake bridge holds each dispatch until `reply`; a throw is a dispatch that rejects. */
const holdDispatches = (app: App) => {
  const bridge = installFakeBridge();

  bridge.answer(
    "dispatch",
    ({ command }) =>
      new Promise((resolve, reject) => {
        // SAFETY: decide() only dispatches RespondToApproval, which carries a requestId.
        const { requestId } = command as { readonly requestId: string };

        app.calls.push({
          name: nameOf(requestId),
          reply: (outcome) =>
            outcome === "throw"
              ? reject(new Error("the bridge closed"))
              : resolve(
                  outcome === "ok"
                    ? { ok: true, value: { sequence: null } }
                    : { ok: false, error: { code: "CommandRejected", message: "no such request" } }
                ),
        });
      })
  );
};

/** The card's Approve or Deny, its answer for the user, and the inbox's, all through `decide`. */
const answer = (app: App, a: Extract<Act, { op: "answer" }>): Reply => {
  // A resolved request's views are gone: nothing answers it any more.
  if (app.resolved.has(a.name)) return { kind: "other", act: a };
  const before = approvalAnswers.get(keyOf(a.name));

  const target = {
    hostKey: HOST,
    sessionId: REQUESTS[a.name].sessionId,
    request: REQUESTS[a.name],
  };

  // decide() starts the answer before it awaits: a new snapshot is an answer it took.
  app.decided.push(decide(target, decisionOf(a.answer), a.path === "auto"));

  return {
    kind: "answered",
    name: a.name,
    path: a.path,
    sent: approvalAnswers.get(keyOf(a.name)) !== before,
  };
};

/** What the settler does on every change: answers of requests no longer pending go. */
const sweep = (app: App) =>
  forgetAnswersExcept(new Set(NAMES.flatMap((n) => (app.resolved.has(n) ? [] : [keyOf(n)]))));

const reply = async (app: App, index: number, outcome: Outcome): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other", act: { op: "reply", index, outcome } };
  call.reply(outcome);
  await settle();
  sweep(app);

  return { kind: "replied", name: call.name, ok: outcome === "ok" };
};

const approvalsHost = host<App, Act, Reply, Snap>({
  open: () => {
    clearDecisions();
    const app: App = { calls: [], decided: [], resolved: new Set() };

    holdDispatches(app);

    return app;
  },
  async act(app, a) {
    if (a.op === "answer") return answer(app, a);

    if (a.op === "reply") return reply(app, a.index, a.outcome);
    app.resolved.add(a.name);
    sweep(app);

    return { kind: "other", act: a };
  },
  observe: (app) => ({
    inFlight: app.calls.length,
    // SAFETY: the entries are built from NAMES, one per name.
    inFlightPer: Object.fromEntries(
      NAMES.map((name) => [name, app.calls.filter((c) => c.name === name).length])
    ) as Snap["inFlightPer"],
    // SAFETY: the entries are built from NAMES, one per name.
    states: Object.fromEntries(
      NAMES.map((name) => {
        const snapshot = approvalAnswers.get(keyOf(name));
        const view = approvalCardViewOf(approvalCardInput(snapshot, false));

        return [
          name,
          {
            state: String(snapshot.value),
            line: ApprovalCardView.$is("Settled")(view) ? view.line : null,
          },
        ];
      })
    ) as Snap["states"],
  }),
  async close(app) {
    await settle();

    for (const call of app.calls.splice(0)) call.reply("refused");
    await Promise.all(app.decided);
    standInBridge(null);
  },
});

interface Expected {
  state: "open" | "sending" | "accepted" | "refused";
  auto: boolean;
  resolved: boolean;
  /** A reply the Host accepted for this request since it was asked. */
  acceptedOnce: boolean;
  /** Answers sent and not yet replied to. */
  inFlight: number;
}

interface State {
  records: Record<Name, Expected>;
}

const open = (): Expected => ({
  state: "open",
  auto: false,
  resolved: false,
  acceptedOnce: false,
  inFlight: 0,
});

/** One answer per request: from open, or after a refusal when the user sends it. */
const may = (r: Expected, path: Path) =>
  r.state === "open" || (r.state === "refused" && path !== "auto");

const applyReply = (state: State, r: Reply) => {
  if (r.kind === "other") {
    if (r.act.op === "resolve") {
      const prev = state.records[r.act.name];

      state.records[r.act.name] = { ...open(), resolved: true, inFlight: prev.inFlight };
    }

    return;
  }

  const prev = state.records[r.name];

  if (r.kind === "replied") state.records[r.name] = { ...prev, inFlight: prev.inFlight - 1 };

  if (prev.resolved) return;

  if (r.kind === "answered") {
    expect(r.sent, `sent-iff-the-machine-allows:${r.name}:${r.path}`).toEqual(may(prev, r.path));

    if (r.sent)
      state.records[r.name] = {
        ...prev,
        state: "sending",
        auto: r.path === "auto",
        inFlight: prev.inFlight + 1,
      };

    return;
  }

  if (prev.state !== "sending") return;
  state.records[r.name] = {
    ...prev,
    inFlight: prev.inFlight - 1,
    state: r.ok ? "accepted" : "refused",
    acceptedOnce: prev.acceptedOnce || r.ok,
  };
};

export default test<Act, State, { approvals: typeof approvalsHost }>({
  id: "data-source-approval-answers",
  maxSteps: 14,
  concurrency: 2,
  hosts: { approvals: approvalsHost },
  state: () => ({ records: { a: open(), b: open() } }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = NAMES.flatMap((name) => [
      choice<Act>({ op: "answer", name, path: "card", answer: "approved" }, 3),
      choice<Act>({ op: "answer", name, path: "card", answer: "denied" }, 2),
      choice<Act>({ op: "answer", name, path: "auto", answer: "approved" }, 3),
      choice<Act>({ op: "answer", name, path: "inbox", answer: "approved" }, 2),
      choice<Act>({ op: "answer", name, path: "inbox", answer: "denied" }, 2),
      choice<Act>({ op: "resolve", name }, 1),
    ]);

    for (let index = 0; index < w.snapshots.approvals.inFlight; index++) {
      out.push(choice<Act>({ op: "reply", index, outcome: "ok" }, 3));
      out.push(choice<Act>({ op: "reply", index, outcome: "refused" }, 3));
      out.push(choice<Act>({ op: "reply", index, outcome: "throw" }, 1));
    }

    return out;
  },
  act(w, a) {
    w.hosts.approvals.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: approvalsHost.act only returns Reply values.
    applyReply(w.state, raw as Reply);
  },
  check(w) {
    const snap = w.snapshots.approvals;

    for (const name of NAMES) {
      const expected = w.state.records[name];

      expect(snap.inFlightPer[name] <= 1, `at-most-one-answer-in-flight:${name}`).toEqual(true);

      if (expected.resolved) {
        // An answer in flight outlives its request's view, so a Host reply still lands.
        expect(snap.states[name].state, `a-resolved-request-is-forgotten:${name}`).toEqual(
          expected.inFlight > 0 ? "sending" : "open"
        );
        continue;
      }

      expect(snap.states[name].state, `store-matches-model:${name}`).toEqual(expected.state);
      expect(
        snap.states[name].line === null || expected.acceptedOnce,
        `settled-only-after-the-host-accepted:${name}`
      ).toEqual(true);
    }
  },
});
