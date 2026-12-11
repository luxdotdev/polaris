/**
 * Interleaving model (ADR 0143) for answering Data Source Approvals (03-10): requests answered
 * from the card, for the user (the card's effect and the settler) and from the inbox, replies in
 * any order, a request resolving while an answer is in flight, a revoke after which the Host asks
 * again, and a write approved from elsewhere while the window is hidden, unfocused or covered.
 */
import "../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { type ApprovalRequest, TurnId } from "@polaris/protocol";
import { cleanup, render } from "@testing-library/react";
import { Predicate } from "effect";
import { createElement } from "react";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { Decisions } from "../../../commands.ts";
import {
  APPROVAL_PART,
  APPROVAL_VIEWPORT,
  useShownApproval,
} from "../../../shell/approvalInView.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { approve, decide } from "../../needs-you/respond.ts";
import { FIXTURE_SESSIONS, fixtureDataApproval } from "../preview/fixtures.ts";
import { fixtureWriteApproval } from "../preview/writeFixtures.ts";
import {
  type Answer,
  approvalAnswers,
  approvalCardInput,
  ApprovalCardView,
  approvalCardViewOf,
} from "./answer.ts";
import { clearDecisions } from "./decide.ts";
import { settleCovered } from "./settle.ts";

const HOST = "local";

/** `c` is the request the Host raises for the same target after the user revokes it. */
const NAMES = ["a", "b", "c"] as const;

type Name = (typeof NAMES)[number];

const asking = (name: Name, sessionId = FIXTURE_SESSIONS.backfill.id) =>
  fixtureDataApproval(sessionId, TurnId.make(`turn-${name}`), undefined, {
    id: `r-tear-${name}`,
  });

const REQUESTS: Record<Name, ApprovalRequest> = {
  a: asking("a"),
  b: asking("b", FIXTURE_SESSIONS.overdue.id),
  c: asking("c", FIXTURE_SESSIONS.overdue.id),
};

const WRITE = fixtureWriteApproval(undefined, { id: "r-tear-write" });

const keyOf = (name: Name) => hostApprovalKey(HOST, REQUESTS[name]);

const nameOf = (requestId: string): Name | "write" =>
  requestId === WRITE.id ? "write" : (NAMES.find((n) => REQUESTS[n].id === requestId) ?? "a");

type Path = "card" | "auto" | "inbox";

type Outcome = "ok" | "refused" | "throw";

type Window = "visible" | "focused" | "uncovered";

type Act =
  | { readonly op: "answer"; readonly name: Name; readonly path: Path; readonly answer: Answer }
  | { readonly op: "reply"; readonly index: number; readonly outcome: Outcome }
  | { readonly op: "resolve"; readonly name: Name }
  | { readonly op: "revoke" }
  | { readonly op: "window"; readonly part: Window; readonly on: boolean }
  | { readonly op: "run-write" };

/** A RespondToApproval the fake bridge holds until a reply answers it. */
interface Call {
  readonly name: Name;
  readonly remember: boolean;
  readonly reply: (outcome: Outcome) => void;
}

interface App {
  readonly calls: Call[];
  readonly decided: Promise<unknown>[];
  readonly raised: Set<Name>;
  readonly resolved: Set<Name>;
  readonly seen: Record<Window, boolean>;
  writes: number;
}

/** Requests the settler sent for the user in one pass, with whether each would leave a rule. */
type Settled = ReadonlyArray<{ readonly name: Name; readonly remember: boolean }>;

type Reply =
  | {
      readonly kind: "answered";
      readonly name: Name;
      readonly path: Path;
      readonly approved: boolean;
      readonly sent: boolean;
      readonly remember: boolean | null;
    }
  | {
      readonly kind: "replied";
      readonly name: Name;
      readonly ok: boolean;
      readonly settled: Settled;
    }
  | { readonly kind: "changed"; readonly act: Act; readonly settled: Settled }
  | { readonly kind: "ran"; readonly sent: boolean; readonly seen: boolean }
  | { readonly kind: "other" };

interface Snap {
  readonly inFlightPer: Readonly<Record<Name, number>>;
  readonly inFlight: number;
  readonly states: Readonly<Record<Name, { readonly state: string; readonly line: string | null }>>;
}

const decisionOf = (answer: Answer) =>
  answer === "approved"
    ? Decisions.Allow({ remember: true, dataScope: "target" })
    : Decisions.Deny({ reason: null });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The fake bridge holds each answer until `reply`; a write's run is taken at once. */
const holdDispatches = (app: App) => {
  const bridge = installFakeBridge();

  bridge.answer("dispatch", ({ command }) => {
    // SAFETY: decide() only dispatches RespondToApproval, which carries a requestId and decision.
    const { requestId, decision } = command as {
      readonly requestId: string;
      readonly decision: Parameters<typeof decide>[1];
    };

    const name = nameOf(requestId);

    if (name === "write") {
      app.writes++;

      return Promise.resolve({ ok: true, value: { sequence: null } });
    }

    return new Promise((resolve, reject) => {
      app.calls.push({
        name,
        remember: Predicate.isTagged(decision, "Allow") && decision.remember,
        reply: (outcome) =>
          outcome === "throw"
            ? reject(new Error("the bridge closed"))
            : resolve(
                outcome === "ok"
                  ? { ok: true, value: { sequence: null } }
                  : { ok: false, error: { code: "CommandRejected", message: "no such request" } }
              ),
      });
    });
  });
};

const pendingOf = (app: App) =>
  NAMES.flatMap((n) =>
    app.raised.has(n) && !app.resolved.has(n)
      ? [{ sessionId: REQUESTS[n].sessionId, request: REQUESTS[n] }]
      : []
  );

/** What the settler does on every change of the Host's pending requests or the grants. */
const settlePass = (app: App): Settled => {
  const before = app.calls.length;

  settleCovered(new Map([[HOST, pendingOf(app)]]));

  return app.calls.slice(before).map(({ name, remember }) => ({ name, remember }));
};

/** The card's Approve or Deny, its answer for the user, and the inbox's, all through `decide`. */
const answer = (app: App, a: Extract<Act, { op: "answer" }>): Reply => {
  // A request not raised, or resolved, has no view: nothing answers it.
  if (!app.raised.has(a.name) || app.resolved.has(a.name)) return { kind: "other" };
  const before = app.calls.length;

  const target = {
    hostKey: HOST,
    sessionId: REQUESTS[a.name].sessionId,
    request: REQUESTS[a.name],
  };

  // decide() dispatches before it awaits: a new call is an answer it sent.
  app.decided.push(decide(target, decisionOf(a.answer), a.path === "auto"));
  const call = app.calls.length > before ? app.calls.at(-1) : undefined;

  return {
    kind: "answered",
    name: a.name,
    path: a.path,
    approved: a.answer === "approved",
    sent: call !== undefined,
    remember: call?.remember ?? null,
  };
};

const reply = async (app: App, index: number, outcome: Outcome): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other" };
  call.reply(outcome);
  await settle();

  return { kind: "replied", name: call.name, ok: outcome === "ok", settled: settlePass(app) };
};

/** The window as the gate reads it: shown, focused, and the card's parts uncovered or not. */
const installWindow = (app: App) => {
  const cover = document.createElement("div");

  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (app.seen.visible ? "visible" : "hidden"),
  });
  Object.defineProperty(document, "hasFocus", {
    configurable: true,
    value: () => app.seen.focused,
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => (app.seen.uncovered ? document.querySelector(`[${APPROVAL_PART}="run"]`) : cover),
  });
};

const WINDOW_PROPS = ["visibilityState", "hasFocus", "elementFromPoint"] as const;

const WriteCard = () => {
  const ref = useShownApproval(hostApprovalKey(HOST, WRITE));

  return createElement(
    "section",
    { ref, tabIndex: -1 },
    createElement("pre", { [APPROVAL_PART]: "statement" }, "UPDATE …"),
    createElement("div", { [APPROVAL_PART]: "run" }, "Run")
  );
};

/** The write's card in the conversation, its SQL and Run row wholly in a 600 px viewport. */
const showWrite = () => {
  render(createElement("div", { [APPROVAL_VIEWPORT]: "" }, createElement(WriteCard)));
  const viewport = document.querySelector<HTMLElement>(`[${APPROVAL_VIEWPORT}]`);

  if (viewport !== null) viewport.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);

  for (const part of document.querySelectorAll<HTMLElement>(`[${APPROVAL_PART}]`))
    part.getBoundingClientRect = () => new DOMRect(0, 100, 600, 200);
};

const runWrite = (app: App): Reply => {
  const before = app.writes;
  const seen = app.seen.visible && app.seen.focused && app.seen.uncovered;

  app.decided.push(approve({ hostKey: HOST, sessionId: WRITE.sessionId, request: WRITE }));

  return { kind: "ran", sent: app.writes > before, seen };
};

const change = (app: App, a: Act): Reply => {
  if (a.op === "window") {
    app.seen[a.part] = a.on;

    return { kind: "other" };
  }

  if (a.op === "revoke") app.raised.add("c");
  else if (a.op === "resolve") app.resolved.add(a.name);

  return { kind: "changed", act: a, settled: settlePass(app) };
};

const approvalsHost = host<App, Act, Reply, Snap>({
  open: () => {
    clearDecisions();

    const app: App = {
      calls: [],
      decided: [],
      raised: new Set(["a", "b"]),
      resolved: new Set(),
      seen: { visible: true, focused: true, uncovered: true },
      writes: 0,
    };

    holdDispatches(app);
    installWindow(app);
    showWrite();

    return app;
  },
  async act(app, a) {
    if (a.op === "answer") return answer(app, a);

    if (a.op === "reply") return reply(app, a.index, a.outcome);

    if (a.op === "run-write") return runWrite(app);

    return change(app, a);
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
    cleanup();
    standInBridge(null);

    for (const name of WINDOW_PROPS) Reflect.deleteProperty(document, name);
  },
});

interface Expected {
  state: "open" | "sending" | "accepted" | "refused";
  auto: boolean;
  /** The answer in flight is an Approve. */
  approving: boolean;
  resolved: boolean;
  /** A reply the Host accepted for this request since it was asked. */
  acceptedOnce: boolean;
  /** Answers sent and not yet replied to. */
  inFlight: number;
}

interface State {
  records: Record<Name, Expected>;
  /** The Host raised `c`, after the revoke. */
  revoked: boolean;
  /** The user approved a request the Host then took, while `c` was pending: a grant may cover it. */
  coverable: boolean;
}

const open = (): Expected => ({
  state: "open",
  auto: false,
  approving: false,
  resolved: false,
  acceptedOnce: false,
  inFlight: 0,
});

/** One answer per request: from open, or after a refusal when the user sends it. */
const may = (r: Expected, path: Path) =>
  r.state === "open" || (r.state === "refused" && path !== "auto");

/** The settler's answers: each for the user, once, never a rule; `c` only once a grant covers it. */
const applySettled = (state: State, settled: Settled) => {
  for (const { name, remember } of settled) {
    expect(remember, `an-answer-for-the-user-leaves-no-rule:${name}`).toEqual(false);

    if (name === "c")
      expect(state.coverable, "a-request-after-a-revoke-is-the-users").toEqual(true);
    const prev = state.records[name];

    state.records[name] = {
      ...prev,
      state: "sending",
      auto: true,
      approving: true,
      inFlight: prev.inFlight + 1,
    };
  }
};

const applyChanged = (state: State, act: Act) => {
  if (act.op === "revoke" && !state.revoked) {
    state.revoked = true;
    state.coverable = false;
  }

  if (act.op === "resolve") {
    const prev = state.records[act.name];

    state.records[act.name] = { ...open(), resolved: true, inFlight: prev.inFlight };
  }
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const prev = state.records[r.name];

  if (prev.resolved) return;
  expect(r.sent, `sent-iff-the-machine-allows:${r.name}:${r.path}`).toEqual(may(prev, r.path));

  if (r.path === "auto" && r.sent)
    expect(r.remember, `an-answer-for-the-user-leaves-no-rule:${r.name}`).toEqual(false);

  if (r.sent)
    state.records[r.name] = {
      ...prev,
      state: "sending",
      auto: r.path === "auto",
      approving: r.approved,
      inFlight: prev.inFlight + 1,
    };
};

const applyReplied = (state: State, r: Extract<Reply, { kind: "replied" }>) => {
  const prev = state.records[r.name];

  state.records[r.name] = { ...prev, inFlight: prev.inFlight - 1 };

  if (!prev.resolved && prev.state === "sending") {
    state.records[r.name] = {
      ...prev,
      inFlight: prev.inFlight - 1,
      state: r.ok ? "accepted" : "refused",
      acceptedOnce: prev.acceptedOnce || r.ok,
    };

    const c = state.records.c;

    if (r.ok && prev.approving && !prev.auto && state.revoked && !c.resolved)
      state.coverable = true;
  }

  applySettled(state, r.settled);
};

const applyReply = (state: State, r: Reply) => {
  if (r.kind === "ran") {
    expect(r.sent, "a-write-runs-from-elsewhere-only-while-seen").toEqual(r.seen);

    return;
  }

  if (r.kind === "answered") applyAnswered(state, r);
  else if (r.kind === "replied") applyReplied(state, r);
  else if (r.kind === "changed") {
    applyChanged(state, r.act);
    applySettled(state, r.settled);
  }
};

const windowChoices = (): Choice<Act>[] =>
  (["visible", "focused", "uncovered"] as const).flatMap((part) => [
    choice<Act>({ op: "window", part, on: false }, 1),
    choice<Act>({ op: "window", part, on: true }, 1),
  ]);

export default test<Act, State, { approvals: typeof approvalsHost }>({
  id: "data-source-approval-answers",
  maxSteps: 18,
  concurrency: 2,
  hosts: { approvals: approvalsHost },
  state: () => ({
    records: { a: open(), b: open(), c: open() },
    revoked: false,
    coverable: false,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = NAMES.flatMap((name) => [
      choice<Act>({ op: "answer", name, path: "card", answer: "approved" }, 3),
      choice<Act>({ op: "answer", name, path: "card", answer: "denied" }, 2),
      choice<Act>({ op: "answer", name, path: "auto", answer: "approved" }, 2),
      choice<Act>({ op: "answer", name, path: "inbox", answer: "approved" }, 2),
      choice<Act>({ op: "answer", name, path: "inbox", answer: "denied" }, 1),
      choice<Act>({ op: "resolve", name }, 1),
    ]);

    out.push(choice<Act>({ op: "revoke" }, 2), choice<Act>({ op: "run-write" }, 2));
    out.push(...windowChoices());

    for (let index = 0; index < w.snapshots.approvals.inFlight; index++) {
      out.push(choice<Act>({ op: "reply", index, outcome: "ok" }, 3));
      out.push(choice<Act>({ op: "reply", index, outcome: "refused" }, 2));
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
