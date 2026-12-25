/**
 * Interleaving model (ADR 0143) for answering Data Source Approvals (03-10): requests answered
 * from the card, for the user (the card's effect and the settler) and from the inbox, replies in
 * any order, a request resolving while an answer is in flight, a revoke that withdraws what it
 * covers (on a Host that does; V-380) after which the Host asks again, the Data Sources list each card reads (lagging, delivered late in
 * order, failed, away; V-387, V-496), and a write approved
 * from elsewhere while the window is hidden, unfocused or covered.
 */
import "../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { type ApprovalRequest, type DataSource, TurnId, Sequence } from "@polaris/protocol";
import {
  type FeedState,
  feedEnd,
  feedReopen,
  feedStart,
  feedValue,
  resourceOf,
} from "@polaris/view-state";
import { cleanup, render } from "@testing-library/react";
import { Option, Predicate } from "effect";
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
import type { IpcError } from "../../../../shared/api.ts";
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
import { answersForUser, LISTED_START, type ListedSeen, listedStep, listingOf } from "./listed.ts";
import { listedAt } from "./listed.testing.ts";
import { dataSourceTarget } from "./model.ts";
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

/** What the bridge answers: `unrecorded` is an ack whose request the Host had withdrawn. */
type Delivered = Outcome | "unrecorded";

type Window = "visible" | "focused" | "uncovered";

type Act =
  | { readonly op: "answer"; readonly name: Name; readonly path: Path; readonly answer: Answer }
  | { readonly op: "reply"; readonly index: number; readonly outcome: Outcome }
  | { readonly op: "resolve"; readonly name: Name }
  | { readonly op: "revoke" }
  | { readonly op: "host"; readonly withdraws: boolean }
  | { readonly op: "approve-elsewhere" }
  | { readonly op: "list" }
  /** The oldest list the Host sent when its rule changed, whatever it did since. */
  | { readonly op: "arrive" }
  | { readonly op: "feed"; readonly to: "fail" | "reopen" | "away" | "back" }
  | { readonly op: "window"; readonly part: Window; readonly on: boolean }
  | { readonly op: "run-write" }
  | { readonly op: "deny-write" };

/** A RespondToApproval the fake bridge holds until a reply answers it. */
interface Call {
  readonly name: Name;
  readonly remember: boolean;
  /** `c` was pending when it was sent. */
  readonly cPending: boolean;
  readonly reply: (outcome: Delivered) => void;
}

interface App {
  readonly calls: Call[];
  readonly decided: Promise<unknown>[];
  readonly raised: Set<Name>;
  readonly resolved: Set<Name>;
  readonly seen: Record<Window, boolean>;
  writes: number;
  /** The Host accepted a user's Approve sent while `c` was pending: a grant may cover it. */
  coverable: boolean;
  /** The Host's last event. */
  sequence: number;
  /** The event of the Host's rule for the target; null without one. */
  approvedAt: number | null;
  /** The Host's last event when it raised each request. */
  readonly askedAfter: Record<Name, number>;
  /** Lists the Host sent as its rule changed that haven't arrived yet, oldest first. */
  readonly inTransit: ReadonlyArray<DataSource>[];
  /** The Host advertises REVOKE_WITHDRAWS: a revoke withdraws the requests it covers. */
  withdraws: boolean;
  /** Requests a revoke withdrew: the Host records no answer for them after. */
  readonly withdrawn: Set<Name>;
  /** The Data Sources watch, as it folds what reached it; it lags the Host. */
  feed: FeedState<ReadonlyArray<DataSource>, IpcError>;
  away: boolean;
  /** What each request's card has seen of the list since it showed. */
  readonly cards: Partial<Record<Name, ListedSeen>>;
}

/** An answer a card sent for the user from the list, and what was true when it did. */
interface ListedSent {
  readonly name: Name;
  readonly hostApproves: boolean;
  readonly feedLive: boolean;
  /** The Host withdraws on revoke. */
  readonly withdraws: boolean;
}

/** Requests the settler sent for the user in one pass, with whether each would leave a rule. */
type Settled = ReadonlyArray<{ readonly name: Name; readonly remember: boolean }>;

/**
 * One settler pass: what it sent, and whether the Host had by then accepted a user's Approve sent
 * while `c` was pending (replies of one round land in any order, so the Host records it).
 */
interface SettlePass {
  readonly settled: Settled;
  readonly coverable: boolean;
  /** The Host withdraws on revoke. */
  readonly withdraws: boolean;
}

type Reply =
  | {
      readonly kind: "answered";
      readonly name: Name;
      readonly path: Path;
      readonly approved: boolean;
      readonly sent: boolean;
      readonly remember: boolean | null;
      /** The Host withdraws on revoke. */
      readonly withdraws: boolean;
    }
  | {
      readonly kind: "replied";
      readonly name: Name;
      readonly ok: boolean;
      /** The Host recorded it; never for a request a revoke withdrew first. */
      readonly recorded: boolean;
      readonly pass: SettlePass;
    }
  | {
      readonly kind: "changed";
      readonly act: Act;
      /** What a revoke withdrew. */
      readonly withdrawn: ReadonlyArray<Name>;
      readonly pass: SettlePass;
    }
  | {
      readonly kind: "ran";
      readonly sent: boolean;
      readonly seen: boolean;
      /** The write had an answer already: no path may send another (V-389). */
      readonly taken: boolean;
    }
  | { readonly kind: "denied-write"; readonly sent: boolean; readonly taken: boolean }
  | { readonly kind: "other" };

type Replied = Reply & { readonly listed: ReadonlyArray<ListedSent> };

interface Snap {
  readonly inFlightPer: Readonly<Record<Name, number>>;
  readonly inFlight: number;
  /** Answers the Host was sent for the write. */
  readonly writes: number;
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

      return Promise.resolve({ ok: true, value: { sequence: Sequence.make(1) } });
    }

    return new Promise((resolve, reject) => {
      app.calls.push({
        name,
        remember: Predicate.isTagged(decision, "Allow") && decision.remember,
        cPending: app.raised.has("c") && !app.resolved.has("c"),
        reply: (outcome) =>
          outcome === "throw"
            ? reject(new Error("the bridge closed"))
            : resolve(
                outcome === "ok" || outcome === "unrecorded"
                  ? {
                      ok: true,
                      value: { sequence: outcome === "ok" ? Sequence.make(1) : null },
                    }
                  : { ok: false, error: { code: "CommandRejected", message: "no such request" } }
              ),
      });
    });
  });
};

/** The write stays pending: the Host's resolution of it is never folded here. */
const pendingOf = (app: App) => [
  ...NAMES.flatMap((n) =>
    app.raised.has(n) && !app.resolved.has(n)
      ? [{ sessionId: REQUESTS[n].sessionId, request: REQUESTS[n] }]
      : []
  ),
  { sessionId: WRITE.sessionId, request: WRITE },
];

/** What the settler does on every change of the Host's pending requests or the grants. */
const settlePass = (app: App): SettlePass => {
  const before = app.calls.length;

  settleCovered(new Map([[HOST, pendingOf(app)]]), () => app.withdraws);

  return {
    settled: app.calls.slice(before).map(({ name, remember }) => ({ name, remember })),
    coverable: app.coverable,
    withdraws: app.withdraws,
  };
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
  app.decided.push(
    a.path === "inbox" && a.answer === "approved"
      ? approve(target)
      : decide(
          target,
          decisionOf(a.answer),
          a.path === "auto" ? { revokeWins: app.withdraws } : null
        )
  );
  const call = app.calls.length > before ? app.calls.at(-1) : undefined;

  return {
    kind: "answered",
    name: a.name,
    path: a.path,
    approved: a.answer === "approved",
    sent: call !== undefined,
    remember: call?.remember ?? null,
    withdraws: app.withdraws,
  };
};

const reply = async (app: App, index: number, outcome: Outcome): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other" };
  const recorded = outcome === "ok" && !app.withdrawn.has(call.name);

  // Only a user's Approve carries remember, and covers only what was pending when it was sent.
  if (recorded && call.remember && call.cPending && !app.resolved.has("c")) app.coverable = true;
  call.reply(outcome === "ok" && !recorded ? "unrecorded" : outcome);
  await settle();

  return {
    kind: "replied",
    name: call.name,
    ok: outcome === "ok",
    recorded,
    pass: settlePass(app),
  };
};

/** The window as the gate reads it: shown, focused, and the card's parts uncovered or not. */
const installWindow = (app: App) => {
  const cover = document.createElement("div");

  /** What is painted at any point of the card, topmost first. */
  const stack = () => {
    const run = document.querySelector(`[${APPROVAL_PART}="run"]`);

    return [...(app.seen.uncovered ? [] : [cover]), ...(run === null ? [] : [run])];
  };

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
    value: () => stack()[0] ?? null,
  });
  Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: stack });
};

const WINDOW_PROPS = [
  "visibilityState",
  "hasFocus",
  "elementFromPoint",
  "elementsFromPoint",
] as const;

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

/** The write card's Deny with its reason, sent like the card does. */
const denyWrite = (app: App): Reply => {
  const before = app.writes;
  const target = { hostKey: HOST, sessionId: WRITE.sessionId, request: WRITE };

  app.decided.push(decide(target, Decisions.Deny({ reason: "do not run" })));

  return { kind: "denied-write", sent: app.writes > before, taken: before > 0 };
};

const runWrite = (app: App): Reply => {
  const before = app.writes;
  const seen = app.seen.visible && app.seen.focused && app.seen.uncovered;

  app.decided.push(approve({ hostKey: HOST, sessionId: WRITE.sessionId, request: WRITE }));

  return { kind: "ran", sent: app.writes > before, seen, taken: before > 0 };
};

const FEED_FAILURE: IpcError = { code: "Unavailable", message: "the sources can't be read" };

/** The Host's list now. A Host that can't withdraw is an older one, so it numbers nothing. */
const listOf = ({ approvedAt, withdraws }: Pick<App, "approvedAt" | "withdraws">) => {
  const view =
    approvedAt === null
      ? listedAt("needs-approval")
      : listedAt("approved", withdraws ? approvedAt : undefined);

  // SAFETY: listedAt builds a Ready view.
  return (view as Extract<typeof view, { _tag: "Ready" }>).value;
};

const sourcesView = (app: App) => resourceOf(app.feed, app.away ? "reconnecting" : "connected");

/** Each shown card reads the list as `useListedApproval` does, and answers for the user when it says. */
const cardsPass = (app: App): ReadonlyArray<ListedSent> => {
  const view = sourcesView(app);
  const sent: ListedSent[] = [];

  for (const name of NAMES) {
    if (!app.raised.has(name) || app.resolved.has(name)) continue;
    const target = dataSourceTarget(REQUESTS[name]);

    if (target === null) continue;
    const listing = listingOf(view, target, Sequence.make(app.askedAfter[name]));
    const seen = listedStep(app.cards[name] ?? LISTED_START, listing, app.withdraws);

    app.cards[name] = seen;

    if (!answersForUser(seen, listing) || approvalAnswers.get(keyOf(name)).value !== "open")
      continue;
    const before = app.calls.length;

    app.decided.push(
      decide(
        { hostKey: HOST, sessionId: REQUESTS[name].sessionId, request: REQUESTS[name] },
        decisionOf("approved"),
        { revokeWins: app.withdraws }
      )
    );

    if (app.calls.length > before)
      sent.push({
        name,
        hostApproves: app.approvedAt !== null,
        withdraws: app.withdraws,
        feedLive: !app.away && Option.isNone(Option.flatten(app.feed.end)),
      });
  }

  return sent;
};

/** The Host and the sources watch: a rule recorded elsewhere, a list delivered, a failure, the Host away. */
const listChange = (app: App, a: Act) => {
  if (a.op === "approve-elsewhere") {
    app.approvedAt = ++app.sequence;
    app.inTransit.push(listOf(app));
  } else if (a.op === "arrive") {
    const list = app.inTransit.shift();

    if (list !== undefined) app.feed = feedValue(app.feed, list);
  } else if (a.op === "list") {
    // One watch, in order: what it sends now replaces anything still on its way.
    app.inTransit.length = 0;
    app.feed = feedValue(app.feed, listOf(app));
  } else if (a.op === "feed") {
    if (a.to === "fail") app.feed = feedEnd(app.feed, FEED_FAILURE);
    else if (a.to === "reopen") app.feed = feedReopen(app.feed);
    else app.away = a.to === "away";
  }
};

/** The user revokes the target: the Host drops its rule, withdraws what waits if it can, asks again. */
const revoke = (app: App) => {
  if (!app.raised.has("c")) app.coverable = false;
  app.approvedAt = null;
  app.sequence++;
  app.inTransit.push(listOf(app));

  if (app.withdraws)
    for (const name of NAMES)
      if (app.raised.has(name) && !app.resolved.has(name)) {
        app.withdrawn.add(name);
        app.resolved.add(name);
      }

  if (!app.raised.has("c")) app.askedAfter.c = app.sequence;
  app.raised.add("c");
};

const change = (app: App, a: Act): Reply => {
  listChange(app, a);
  const before = new Set(app.withdrawn);

  if (a.op === "window") {
    app.seen[a.part] = a.on;

    return { kind: "other" };
  }

  if (a.op === "revoke") revoke(app);
  else if (a.op === "resolve") app.resolved.add(a.name);
  else if (a.op === "host") {
    app.withdraws = a.withdraws;
    // Another Daemon version is a restart: what the last one was sending is gone.
    app.inTransit.length = 0;
  }

  const withdrawn = [...app.withdrawn].filter((name) => !before.has(name));

  return { kind: "changed", act: a, withdrawn, pass: settlePass(app) };
};

const actOn = async (app: App, a: Act): Promise<Reply> => {
  if (a.op === "answer") return answer(app, a);

  if (a.op === "reply") return reply(app, a.index, a.outcome);

  if (a.op === "run-write") return runWrite(app);

  if (a.op === "deny-write") return denyWrite(app);

  return change(app, a);
};

const approvalsHost = host<App, Act, Replied, Snap>({
  open: () => {
    clearDecisions();

    const app: App = {
      calls: [],
      decided: [],
      raised: new Set(["a", "b"]),
      resolved: new Set(),
      seen: { visible: true, focused: true, uncovered: true },
      writes: 0,
      coverable: false,
      // `a` and `b` are pending, so the Host holds no rule; the list says so.
      sequence: 2,
      approvedAt: null,
      askedAfter: { a: 0, b: 1, c: 2 },
      inTransit: [],
      withdraws: true,
      withdrawn: new Set(),
      feed: feedValue(feedStart(), listOf({ approvedAt: null, withdraws: true })),
      away: false,
      cards: {},
    };

    holdDispatches(app);
    installWindow(app);
    showWrite();

    return app;
  },
  async act(app, a): Promise<Replied> {
    const reply = await actOn(app, a);

    return { ...reply, listed: cardsPass(app) };
  },
  observe: (app) => ({
    inFlight: app.calls.length,
    writes: app.writes,
    // SAFETY: the entries are built from NAMES, one per name.
    inFlightPer: Object.fromEntries(
      NAMES.map((name) => [name, app.calls.filter((c) => c.name === name).length])
    ) as Snap["inFlightPer"],
    // SAFETY: the entries are built from NAMES, one per name.
    states: Object.fromEntries(
      NAMES.map((name) => {
        const snapshot = approvalAnswers.get(keyOf(name));

        const view = approvalCardViewOf(
          approvalCardInput(snapshot, { alreadyApproved: false, forUser: false })
        );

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
const applySettled = (state: State, { settled, coverable, withdraws }: SettlePass) => {
  for (const { name, remember } of settled) {
    expect(remember, `an-answer-for-the-user-leaves-no-rule:${name}`).toEqual(false);
    expect(withdraws, `no-answer-for-the-user-on-a-host-a-revoke-cant-win:${name}`).toEqual(true);

    if (name === "c") expect(coverable, "a-request-after-a-revoke-is-the-users").toEqual(true);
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

const resolveIn = (state: State, name: Name) => {
  const prev = state.records[name];

  state.records[name] = { ...open(), resolved: true, inFlight: prev.inFlight };
};

const applyChanged = (state: State, act: Act, withdrawn: ReadonlyArray<Name>) => {
  if (act.op === "revoke") state.revoked = true;

  for (const name of withdrawn) resolveIn(state, name);

  if (act.op === "resolve") resolveIn(state, act.name);
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const prev = state.records[r.name];

  if (prev.resolved) return;
  // An answer for the user is never sent to a Host where a revoke may lose (V-394).
  expect(r.sent, `sent-iff-the-machine-allows:${r.name}:${r.path}`).toEqual(
    may(prev, r.path) && (r.path !== "auto" || r.withdraws)
  );

  if (r.path === "auto" && r.sent)
    expect(r.remember, `an-answer-for-the-user-leaves-no-rule:${r.name}`).toEqual(false);

  if (r.path === "inbox" && r.sent)
    expect(r.remember, `an-approve-that-shows-no-scope-leaves-no-rule:${r.name}`).toEqual(false);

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
      state: r.recorded ? "accepted" : "refused",
      acceptedOnce: prev.acceptedOnce || r.recorded,
    };
  }

  applySettled(state, r.pass);
};

/** A card answers for the user only from a live list, and only while the Host holds the rule. */
const applyListed = (state: State, listed: ReadonlyArray<ListedSent>) => {
  for (const { name, hostApproves, feedLive, withdraws } of listed) {
    expect(withdraws, `no-answer-for-the-user-on-a-host-a-revoke-cant-win:${name}`).toEqual(true);
    expect(feedLive, `no-auto-answer-from-a-failed-or-away-feed:${name}`).toEqual(true);
    expect(hostApproves, `no-auto-answer-after-a-revoke:${name}`).toEqual(true);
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

const applyReply = (state: State, r: Replied) => {
  if (r.kind === "ran")
    expect(r.sent, "a-write-runs-from-elsewhere-only-while-seen").toEqual(r.seen && !r.taken);
  else if (r.kind === "denied-write")
    expect(r.sent, "a-write-takes-one-answer-from-any-path").toEqual(!r.taken);
  else if (r.kind === "answered") applyAnswered(state, r);
  else if (r.kind === "replied") applyReplied(state, r);
  else if (r.kind === "changed") {
    applyChanged(state, r.act, r.withdrawn);
    applySettled(state, r.pass);
  }

  applyListed(state, r.listed);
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

    out.push(choice<Act>({ op: "revoke" }, 5), choice<Act>({ op: "run-write" }, 2));
    out.push(
      choice<Act>({ op: "host", withdraws: false }, 3),
      choice<Act>({ op: "host", withdraws: true }, 1)
    );
    out.push(choice<Act>({ op: "deny-write" }, 1));
    out.push(choice<Act>({ op: "approve-elsewhere" }, 5), choice<Act>({ op: "list" }, 3));
    out.push(
      ...(["fail", "reopen", "away", "back"] as const).map((to) =>
        choice<Act>({ op: "feed", to }, 1)
      )
    );
    out.push(...windowChoices());
    out.push(choice<Act>({ op: "arrive" }, 12));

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
    // SAFETY: approvalsHost.act only returns Replied values.
    applyReply(w.state, raw as Replied);
  },
  check(w) {
    const snap = w.snapshots.approvals;

    expect(snap.writes <= 1, "a-write-takes-one-answer-from-any-path").toEqual(true);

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
