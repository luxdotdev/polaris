/**
 * Interleaving model (ADR 0143) for answering Data Source Approvals (03-10): two requests answered
 * from the card, for the user (the card's effect and the settler) and from the inbox, with replies
 * in any order and a request that resolves while an answer is in flight.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { type ApprovalDecision, type ApprovalRequest, TurnId } from "@polaris/protocol";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { Decisions } from "../../../commands.ts";
import { FIXTURE_SESSIONS, fixtureDataApproval } from "../preview/fixtures.ts";
import {
  type Answer,
  approvalAnswers,
  approvalCardInput,
  ApprovalCardView,
  approvalCardViewOf,
} from "./answer.ts";
import {
  clearApprovalAnswers,
  decisionStore,
  forgetAnswersExcept,
  forgetDecision,
  noteDecision,
  noteGrant,
  startAnswer,
} from "./decide.ts";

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

type Path = "card" | "auto" | "inbox";

type Act =
  | { readonly op: "answer"; readonly name: Name; readonly path: Path; readonly answer: Answer }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean }
  | { readonly op: "resolve"; readonly name: Name };

interface Call {
  readonly name: Name;
  readonly decision: ApprovalDecision;
  readonly resolve: (ok: boolean) => void;
  readonly done: Promise<void>;
}

interface App {
  readonly calls: Call[];
  readonly resolved: Set<Name>;
}

type Reply =
  | { readonly kind: "answered"; readonly name: Name; readonly path: Path; readonly sent: boolean }
  | { readonly kind: "replied"; readonly name: Name; readonly ok: boolean }
  | { readonly kind: "other"; readonly act: Act };

interface Snap {
  readonly inFlight: number;
  readonly states: Readonly<Record<Name, { readonly state: string; readonly line: string | null }>>;
}

const decisionOf = (answer: Answer) =>
  answer === "approved"
    ? Decisions.Allow({ remember: true, dataScope: "target" })
    : Decisions.Deny({ reason: null });

/** As `needs-you/respond.ts`'s `decide` does: note, send, then grant or forget on the reply. */
const dispatch = (app: App, name: Name, decision: ApprovalDecision) => {
  const request = REQUESTS[name];
  let resolve: (ok: boolean) => void = () => undefined;

  noteDecision(keyOf(name), request, decision);

  const done = new Promise<boolean>((r) => {
    resolve = r;
  }).then((ok) => {
    if (ok) noteGrant(HOST, request, decision);
    else forgetDecision(keyOf(name));
  });

  app.calls.push({ name, decision, resolve, done });
};

const answer = (app: App, a: Extract<Act, { op: "answer" }>): Reply => {
  // A resolved request's card is gone: nothing answers it any more.
  if (app.resolved.has(a.name)) return { kind: "other", act: a };
  const decision = decisionOf(a.answer);
  // The inbox sends whatever the card shows; the card and the settler ask the machine first.
  const sent = a.path === "inbox" || startAnswer(keyOf(a.name), a.answer, a.path === "auto");

  if (sent) dispatch(app, a.name, decision);

  return { kind: "answered", name: a.name, path: a.path, sent };
};

const reply = async (app: App, index: number, ok: boolean): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other", act: { op: "reply", index, ok } };
  call.resolve(ok);
  await call.done;

  return { kind: "replied", name: call.name, ok };
};

const approvalsHost = host<App, Act, Reply, Snap>({
  open: () => {
    clearApprovalAnswers();
    decisionStore.setState({ scopes: {}, originScopes: {}, decided: {}, grants: [] });

    return { calls: [], resolved: new Set() };
  },
  async act(app, a) {
    if (a.op === "answer") return answer(app, a);

    if (a.op === "reply") return reply(app, a.index, a.ok);
    app.resolved.add(a.name);
    forgetAnswersExcept(new Set(NAMES.flatMap((n) => (app.resolved.has(n) ? [] : [keyOf(n)]))));

    return { kind: "other", act: a };
  },
  observe: (app) => ({
    inFlight: app.calls.length,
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
    for (const call of app.calls.splice(0)) {
      call.resolve(false);
      await call.done;
    }
  },
});

interface Expected {
  state: "open" | "sending" | "accepted" | "refused";
  auto: boolean;
  resolved: boolean;
  /** A reply the Host accepted for this request since it was asked. */
  acceptedOnce: boolean;
}

interface State {
  records: Record<Name, Expected>;
}

const open = (): Expected => ({ state: "open", auto: false, resolved: false, acceptedOnce: false });

const may = (r: Expected, path: Path) => {
  if (path === "inbox") return true;

  return r.state === "open" || (r.state === "refused" && path === "card");
};

const applyReply = (state: State, r: Reply) => {
  if (r.kind === "other") {
    if (r.act.op === "resolve") state.records[r.act.name] = { ...open(), resolved: true };

    return;
  }

  const prev = state.records[r.name];

  if (prev.resolved) return;

  if (r.kind === "answered") {
    expect(r.sent, `sent-iff-the-machine-allows:${r.name}:${r.path}`).toEqual(may(prev, r.path));

    // An inbox answer over one in flight or taken changes nothing but its own reply.
    if (r.sent && (prev.state === "open" || prev.state === "refused"))
      state.records[r.name] = { ...prev, state: "sending", auto: r.path === "auto" };

    return;
  }

  if (prev.state !== "sending") return;
  state.records[r.name] = {
    ...prev,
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
      choice<Act>({ op: "resolve", name }, 1),
    ]);

    for (let index = 0; index < w.snapshots.approvals.inFlight; index++) {
      out.push(choice<Act>({ op: "reply", index, ok: true }, 3));
      out.push(choice<Act>({ op: "reply", index, ok: false }, 3));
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

      if (expected.resolved) {
        expect(snap.states[name].state, `a-resolved-request-is-forgotten:${name}`).toEqual("open");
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
