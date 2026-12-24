import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type ApprovalRequest, SessionId, TurnId, Sequence } from "@polaris/protocol";
import { dismissToast } from "@polaris/ui";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { Decisions } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { type ApprovalTarget, approve as quickApprove, decide } from "../../needs-you/respond.ts";
import { drained } from "../../session/drain.testing.ts";
import { FIXTURE_DATA_TARGET, FIXTURE_SESSIONS, fixtureDataApproval } from "../preview/fixtures.ts";
import { DATA_AT, dataHost, dataHostModel } from "../preview/scene.ts";
import { fixtureWriteApproval } from "../preview/writeFixtures.ts";
import { approvalAnswers } from "./answer.ts";
import { clearDecisions, coveredPending, decisionStore, reconcileGrants } from "./decide.ts";
import { answers, answerWrite } from "../write/answer.ts";
import { denyStore, setDenyDraft } from "../write/deny.ts";
import { approveDecision, dataSourceTarget } from "./model.ts";
import { REVOKE_WITHDRAWS } from "./revokeWins.ts";
import { useSettleCoveredApprovals } from "./settle.ts";

let next = 0;

const asking = (
  sessionId: SessionId,
  database = "analytics",
  port = 3306,
  user: string = FIXTURE_DATA_TARGET.user
): ApprovalRequest =>
  fixtureDataApproval(sessionId, TurnId.make("turn-5"), undefined, {
    id: `r-settle-${++next}`,
    dataSource: { database, port, user },
  });

const target = (request: ApprovalRequest) => {
  const found = dataSourceTarget(request);

  if (found === null) throw new Error("a Data Source Approval");

  return found;
};

describe("what a grant here holds, against what the Host has pending (V-380, V-383)", () => {
  const granted = target(asking(SessionId.make("s-a")));

  const grant = (covering: ReadonlySet<string>) =>
    ({ hostKey: "local", target: granted, scope: "target", covering }) as const;

  const at = (keys: ReadonlyArray<string>) => new Map([["local", new Set(keys)]]);

  test.each([
    [
      "a grant with nothing pending at its Approve covers a request raised after it: none",
      grant(new Set()),
      at(["late"]),
      [],
    ],
    [
      "a grant stays while one request it covers is pending, and covers no later one",
      grant(new Set(["x"])),
      at(["x", "late"]),
      [grant(new Set(["x"]))],
    ],
    ["a grant goes once nothing it covers is pending", grant(new Set(["x"])), at(["late"]), []],
    ["a grant goes with its Host", grant(new Set(["x"])), new Map(), []],
  ] as const)("%s", (_case, held, pending, expected) => {
    expect(reconcileGrants([held], pending)).toEqual(expected);
  });
});

describe("which other requests an approval here answers", () => {
  const a = SessionId.make("s-a");
  const b = SessionId.make("s-b");
  const granted = asking(a);

  test.each([
    ["the same target, another session", asking(b), "target", true],
    ["another database on the server", asking(b, "events"), "target", false],
    ["another database, with the whole server approved", asking(b, "events"), "server", true],
    ["another server", asking(b, "analytics", 3307), "server", false],
    ["the same server as another user", asking(b, "events", 3306, "admin"), "server", false],
  ] as const)("%s", (_case, request, scope, answered) => {
    const covering = new Set([hostApprovalKey("local", request)]);
    const grants = [{ hostKey: "local", target: target(granted), scope, covering }];

    expect(coveredPending("local", [{ sessionId: b, request }], grants)).toHaveLength(
      answered ? 1 : 0
    );
  });

  test("never on another Host, nor a request answered here already", () => {
    const request = asking(b);

    const covering = new Set([
      hostApprovalKey("local", request),
      hostApprovalKey("remote", request),
    ]);

    const grants = [
      { hostKey: "local", target: target(granted), scope: "target" as const, covering },
    ];

    const pending = [{ sessionId: b, request }];

    expect(coveredPending("remote", pending, grants)).toEqual([]);
    approvalAnswers.send(hostApprovalKey("local", request), {
      type: "send",
      answer: "denied",
      auto: false,
    });
    expect(coveredPending("local", pending, grants)).toEqual([]);
  });
});

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  // Approvals other test files made in this process would cover these requests too.
  clearDecisions();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearDecisions();
  denyStore.setState({}, true);
  dismissToast();
});

const Settler = () => {
  useSettleCoveredApprovals();

  return null;
};

/** Two sessions on the data Host, each asking for the same target, with the settler mounted. */
const twoAsking = (revokeWithdraws = true) => {
  const model = dataHostModel();
  const sessions = new Map(model.sessions);
  const ids = [FIXTURE_SESSIONS.backfill.id, FIXTURE_SESSIONS.overdue.id] as const;
  const [first, second] = ids.map((id) => asking(id));

  if (first === undefined || second === undefined) throw new Error("two requests");

  for (const [id, request] of [
    [ids[0], first],
    [ids[1], second],
  ] as const) {
    const entry = sessions.get(id);

    if (entry !== undefined) sessions.set(id, { ...entry, pendingApprovals: [request] });
  }

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      revokeWithdraws
        ? dataHost()
        : {
            ...dataHost(),
            status: {
              ...dataHost().status,
              capabilities: dataHost().status.capabilities.filter((c) => c !== REVOKE_WITHDRAWS),
            },
          },
    ],
    hostModels: { [DATA_AT.hostKey]: { ...model, sessions } },
  }));

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <Settler />
    </AppProvider>
  );

  return { ids, first, second, store };
};

/** The Host raises `request` on `sessionId`, as a new ApprovalRequested folds into its model. */
const raise = (
  store: ReturnType<typeof twoAsking>["store"],
  sessionId: SessionId,
  request: ApprovalRequest | null
) =>
  act(() =>
    store.setState((s) => {
      const model = s.hostModels[DATA_AT.hostKey];

      if (model === undefined) throw new Error("the data Host");
      const sessions = new Map(model.sessions);
      const entry = sessions.get(sessionId);

      if (entry !== undefined)
        sessions.set(sessionId, { ...entry, pendingApprovals: request === null ? [] : [request] });

      return { ...s, hostModels: { ...s.hostModels, [DATA_AT.hostKey]: { ...model, sessions } } };
    })
  );

const answered = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval")
        ? [[command.sessionId, command.decision]]
        : []
    );

const ALLOW = Decisions.Allow({ remember: true, dataScope: "target" });

/** What the settler sends for the user: this request only, never a rule on the Host. */
const ONCE = Decisions.Allow({ remember: false });

/** The card's own Approve, with the scope it shows: only it leaves a rule. */
const approve = (at: ApprovalTarget) => decide(at, approveDecision("target"));

test("an Approve that shows no scope answers its own request only (V-382)", async () => {
  const { ids, first } = twoAsking();

  await quickApprove({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });
  await act(drained);

  expect(answered()).toEqual([[ids[0], ONCE]]);
  expect(decisionStore.getState().grants).toEqual([]);
});

test("approving one session's request answers another's for the same target, once (F3)", async () => {
  const { ids, first } = twoAsking();

  await approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });

  await waitFor(() =>
    expect(answered()).toEqual([
      [ids[0], ALLOW],
      [ids[1], ONCE],
    ])
  );
});

test("a request the Host raises after a revoke, or from another Daemon, is left to the user (V-380, V-383)", async () => {
  const { ids, first, store } = twoAsking();

  await approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });
  await waitFor(() => expect(answered()).toHaveLength(2));
  raise(store, ids[0], null);
  raise(store, ids[1], null);
  await waitFor(() => expect(decisionStore.getState().grants).toEqual([]));

  // The Host only asks again when it holds no rule for the target any more.
  const again = fixtureDataApproval(ids[1], TurnId.make("turn-6"), undefined, {
    id: "r-raised-again",
    dataSource: { database: "analytics", port: 3306, user: FIXTURE_DATA_TARGET.user },
  });

  raise(store, ids[1], again);
  await act(drained);

  expect(answered()).toHaveLength(2);
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, again)).value).toBe("open");
});

test("a grant answers only what was pending when the Host took it, even before it's pruned", async () => {
  const { ids, first, second, store } = twoAsking();

  await approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });
  await waitFor(() => expect(answered()).toHaveLength(2));
  raise(store, ids[0], null);

  const later = fixtureDataApproval(ids[0], TurnId.make("turn-7"), undefined, {
    id: "r-later",
    dataSource: { database: "analytics", port: 3306, user: FIXTURE_DATA_TARGET.user },
  });

  // `second` keeps the grant alive; `later` arrived after it, so it isn't covered.
  raise(store, ids[0], later);
  await act(drained);

  expect(answered().map(([sessionId]) => sessionId)).toEqual([ids[0], second.sessionId]);
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, later)).value).toBe("open");
});

test("a request raised after a revoke while the Approve is in flight is left to the user (V-380)", async () => {
  const replies: Array<() => void> = [];

  bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        replies.push(() => resolve({ ok: true, value: { sequence: Sequence.make(1) } }));
      })
  );
  const { ids, first, store } = twoAsking();
  const approving = approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });

  // The Host takes the Approve, the user revokes, and the Host asks again, before the reply lands.
  const later = fixtureDataApproval(ids[0], TurnId.make("turn-8"), undefined, {
    id: "r-raised-in-flight",
    dataSource: { database: "analytics", port: 3306, user: FIXTURE_DATA_TARGET.user },
  });

  raise(store, ids[0], later);
  await act(async () => replies.shift()?.());
  await approving;
  await waitFor(() => expect(answered()).toHaveLength(2));
  await act(async () => {
    for (const reply of replies.splice(0)) reply();
  });
  await act(drained);

  expect(answered().map(([sessionId]) => sessionId)).toEqual([ids[0], ids[1]]);
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, later)).value).toBe("open");
});

test("an Approve the Host ignored, its request answered already, grants nothing (V-391)", async () => {
  // The first answer's reply was lost; the Host took it, so this retry records no event.
  bridge.answerOk("dispatch", { sequence: null });
  const { ids, first, second } = twoAsking();

  expect(await approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first })).toBe(
    false
  );
  await act(drained);

  expect(answered()).toEqual([[ids[0], ALLOW]]);
  expect(decisionStore.getState().grants).toEqual([]);
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, first)).value).toBe("refused");
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, second)).value).toBe("open");
});

test("a refused Approve grants nothing, so no other request is answered for it", async () => {
  bridge.refuse("dispatch", { code: "CommandRejected", message: "no such request" });
  const { ids, first } = twoAsking();

  expect(await approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first })).toBe(
    false
  );
  await act(drained);

  expect(answered()).toEqual([[ids[0], ALLOW]]);
  expect(decisionStore.getState().grants).toEqual([]);
});

test("an unsent Deny reason goes when its request leaves pending, card shown or not (V-386)", async () => {
  const { ids, first, second, store } = twoAsking();
  const gone = hostApprovalKey(DATA_AT.hostKey, first);
  const kept = hostApprovalKey(DATA_AT.hostKey, second);

  act(() => {
    setDenyDraft(gone, "sentinel: pasted by mistake");
    setDenyDraft(kept, "still asking");
  });
  raise(store, ids[0], null);

  await waitFor(() => expect(Object.keys(denyStore.getState())).toEqual([kept]));
});

test("a sent Deny's reason goes once its request leaves pending, with no card shown (V-393)", async () => {
  const { ids, first, store } = twoAsking();
  const write = fixtureWriteApproval(undefined, { sessionId: ids[0] });
  const key = hostApprovalKey(DATA_AT.hostKey, write);
  const reason = "sentinel: pasted by mistake";

  raise(store, ids[0], write);
  await act(() =>
    answerWrite(key, { hostKey: DATA_AT.hostKey, request: write }, Decisions.Deny({ reason }), {
      kind: "denied",
      reason,
    })
  );
  expect(answers.get(key).value).toBe("done");

  raise(store, ids[0], first);
  await waitFor(() => expect(answers.get(key).value).toBe("idle"));
});

/** RespondToApproval held until the test answers it, as a slow Host's ack. */
const holdAcks = () => {
  const replies: Array<(sequence: number | null) => void> = [];

  bridge.answer(
    "dispatch",
    () =>
      new Promise((resolve) => {
        replies.push((sequence) =>
          resolve({
            ok: true,
            value: { sequence: sequence === null ? null : Sequence.make(sequence) },
          })
        );
      })
  );

  return replies;
};

test("a Host that doesn't withdraw on revoke gets no answer for the user: each asks (V-380)", async () => {
  const { ids, first, second } = twoAsking(false);

  await approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });
  await act(drained);

  expect(decisionStore.getState().grants).toHaveLength(1);
  expect(answered()).toEqual([[ids[0], ALLOW]]);
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, second)).value).toBe("open");
});

test("a revoke withdrew a covered request before the Approve's ack: nothing answers it (V-380, V-383)", async () => {
  const replies = holdAcks();
  const { ids, first, store } = twoAsking();
  const approving = approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });

  // The Host took the Approve, then the revoke withdrew `second`; the ack lands after both.
  raise(store, ids[1], null);
  await act(async () => replies.shift()?.(1));
  await approving;
  await act(drained);

  expect(answered()).toEqual([[ids[0], ALLOW]]);
});

test("an answer sent for the user before the withdrawal showed is refused once, never resent (V-383)", async () => {
  const replies = holdAcks();
  const { ids, first, second, store } = twoAsking();
  const approving = approve({ hostKey: DATA_AT.hostKey, sessionId: ids[0], request: first });

  await act(async () => replies.shift()?.(1));
  await approving;
  await waitFor(() => expect(answered()).toHaveLength(2));
  // The revoke withdrew `second` first, so the Host records nothing for this answer.
  await act(async () => replies.shift()?.(null));
  // Another change here runs the settler again, with `second` still covered by the grant.
  raise(store, ids[0], null);
  await act(drained);

  expect(answered()).toEqual([
    [ids[0], ALLOW],
    [ids[1], ONCE],
  ]);
  expect(approvalAnswers.get(hostApprovalKey(DATA_AT.hostKey, second)).value).toBe("refused");
});
