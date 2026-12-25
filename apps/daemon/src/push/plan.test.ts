import { Schema } from "effect";
import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  ApprovalRequest,
  Constellation,
  ConstellationId,
  ConstellationSettings,
  DataSourceApproval,
  DomainEvent,
  type HostStreamItem,
  HostId,
  RequestId,
  SessionId,
  TurnTrigger,
  WorkspaceId,
} from "@polaris/protocol";
import { liveRequest, type PushMessage, showsRequest } from "@polaris/protocol/relay";
import { hold, settleItem } from "./hold.ts";
import { fitPush } from "./seal.ts";
import {
  emptyPlan,
  FAILED_NO_REPLY,
  markDigestTurn,
  nextSettle,
  type PlanState,
  planItem,
  planSettled,
  pushStillNotifies,
  SETTLE_MS,
} from "./plan.ts";
import {
  approval,
  event,
  questionHandedToUser,
  approvalRequested,
  backgroundTasks,
  CHILD_ID,
  childApprovalRequested,
  childQuestionRequested,
  notified,
  SESSION_ID,
  session,
  sessionCreated,
  snapshot,
  synchronized,
  turn,
  turnEnded,
  turnFailed,
  turnStarted,
  workerSession,
} from "./push.testing.ts";

const host = { hostId: "host-1", hostName: "studio" };

/** The notifier learned from the store model that this Turn is a digest's. */
interface DigestMark {
  readonly digestTurn: string;
}

/** Feeds items at `now`, collecting what they push; then lets settles run until `until`. */
const run = (
  items: ReadonlyArray<readonly [number, HostStreamItem | DigestMark]>,
  until: number
) => {
  let state: PlanState = emptyPlan;
  const sent: Array<PushMessage & { readonly sentAt: number }> = [];

  const settleUpTo = (now: number) => {
    for (let next = nextSettle(state); next !== null && next <= now; next = nextSettle(state)) {
      const planned = planSettled(state, { ...host, now: next });
      state = planned.state;
      sent.push(...planned.send.map(({ message }) => ({ ...message, sentAt: next })));
    }
  };

  for (const [now, item] of items) {
    settleUpTo(now);

    if ("digestTurn" in item) {
      state = markDigestTurn(state, item.digestTurn);
      continue;
    }

    const planned = planItem(state, item, { ...host, now });
    state = planned.state;
    sent.push(...planned.send.map(({ message }) => ({ ...message, sentAt: now })));
  }

  settleUpTo(until);

  return sent;
};

test("a child's push shows the parent but only the owner can answer it", () => {
  const context = { ...host, now: 1 };
  const snapshotState = planItem(emptyPlan, snapshot(), context).state;
  const ready = planItem(snapshotState, synchronized(), context).state;
  const child = planItem(ready, childApprovalRequested("r1"), context).send;
  const parent = planItem(ready, approvalRequested("r1"), context).send;

  expect(child).toMatchObject([
    {
      message: { subtitle: `studio · ${session.title}`, sessionId: CHILD_ID, requestId: "r1" },
      need: { sessionId: CHILD_ID, requestId: "r1" },
      ownerOnly: true,
    },
  ]);

  const resolved = event(
    DomainEvent.cases.ApprovalResolved.make({
      sessionId: SESSION_ID,
      requestId: RequestId.make("r1"),
      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
      resolvedBy: "test",
    })
  );

  expect(settleItem(hold([], [...parent, ...child]), resolved)).toEqual(child);
});

const start = [
  [0, snapshot()],
  [0, synchronized()],
] as const;

const cid = ConstellationId.make("navigated");

const navId = SessionId.make("nav");

const startGraph = (navigator: boolean) => {
  const at = "2026-12-01T00:00:00Z";

  return event(
    DomainEvent.cases.ConstellationStarted.make({
      constellationId: cid,
      revision: 0,
      constellation: new Constellation({
        id: cid,
        hostId: HostId.make("host-1"),
        workspaceId: WorkspaceId.make("w1"),
        leadSessionId: SessionId.make("s1"),
        name: "Launch",
        state: "running",
        revision: 0,
        settings: new ConstellationSettings({ navigator }),
        tasks: [],
        attempts: [],
        pendingNotifications: [],
        createdAt: at,
        updatedAt: at,
      }),
    })
  );
};

const attached = () =>
  event(
    DomainEvent.cases.NavigatorAttached.make({
      constellationId: cid,
      revision: 1,
      sessionId: navId,
    })
  );

const released = () =>
  event(
    DomainEvent.cases.NavigatorReleased.make({
      constellationId: cid,
      revision: 3,
      sessionId: navId,
      reason: "completed",
    })
  );

test("a navigated Lead's completion and question are quiet, not its approval", () => {
  const sent = run(
    [
      ...start,
      [1, startGraph(true)],
      [2, attached()],
      [10, turnEnded("t1", "internal")],
      [20, approvalRequested("q", "question")],
      [30, approvalRequested("approval")],
    ],
    10_000
  );

  expect(sent.map((m) => [m.kind, m.requestId])).toEqual([["needs-you", "approval"]]);
});

test("a quiet Lead's question is pushed once it is handed to the user, even from a hold", () => {
  const context = { ...host, now: 1 };

  const quiet = [snapshot(), synchronized(), startGraph(true), attached()].reduce(
    (state, item) => planItem(state, item, context).state,
    emptyPlan
  );

  const handed = questionHandedToUser("q");
  const held = hold([], planItem(quiet, handed, context).send);

  expect(
    held.filter((push) => pushStillNotifies(quiet, push)).map((push) => push.message.requestId)
  ).toEqual(["q"]);
});

test("a Subagent question pushes under its quiet Lead's title", () => {
  const sent = run(
    [...start, [1, startGraph(true)], [2, attached()], [3, childQuestionRequested("child-q")]],
    10_000
  );

  expect(sent).toMatchObject([
    {
      kind: "needs-you",
      sessionId: CHILD_ID,
      requestId: "child-q",
      category: "question",
      subtitle: `studio · ${session.title}`,
    },
  ]);
});

test("attaching a Navigator drops the Lead's held question but not its Subagent's", () => {
  const context = { ...host, now: 1 };

  const ready = [snapshot(), synchronized(), startGraph(true)].reduce(
    (state, item) => planItem(state, item, context).state,
    emptyPlan
  );

  const held = hold(
    [],
    [
      ...planItem(ready, approvalRequested("lead-q", "question"), context).send,
      ...planItem(ready, childQuestionRequested("child-q"), context).send,
    ]
  );

  const quiet = planItem(ready, attached(), context).state;

  expect(held.map((push) => push.message.requestId)).toEqual(["lead-q", "child-q"]);
  expect(
    held.filter((push) => pushStillNotifies(quiet, push)).map((push) => push.message.requestId)
  ).toEqual(["child-q"]);
});

test.each(["released", "detached", "off"] as const)("Lead pushes resume when %s", (mode) => {
  const removal =
    mode === "released"
      ? event(
          DomainEvent.cases.ConstellationStateChanged.make({
            constellationId: cid,
            revision: 2,
            state: "completed",
          })
        )
      : released();

  const sent = run(
    [
      ...start,
      [1, startGraph(mode !== "off")],
      [2, attached()],
      ...(mode === "off" ? [] : [[3, removal] as const]),
      [4, approvalRequested("q", "question")],
      [5, turnFailed("t1", "Harness failed")],
      [5_000, turnEnded("t2", "Now done")],
    ],
    10_000
  );

  expect(sent.map((m) => m.kind)).toEqual(["needs-you", "turn-ended", "turn-ended"]);
  expect(sent[1]?.title).toBe("Claude Code's turn failed");
});

test.each([false, true])("Watch completion has no generic push (final: %s)", (final) => {
  const watch = turn(
    "watch",
    "Outcome",
    "completed",
    TurnTrigger.cases.WatchTurn.make({
      constellationId: cid,
      leadTurnIds: [],
      sinceRevision: 4,
      final,
    })
  );

  const sent = run(
    [
      ...start,
      ...(final ? [[10, notified("final-outcome", false)] as const] : []),
      [20, event(DomainEvent.cases.TurnEnded.make({ turn: watch }))],
    ],
    10_000
  );

  expect(sent.map((m) => m.kind)).toEqual(final ? ["notify"] : []);
});

describe("push plan", () => {
  test("a new approval pushes Needs You at once with what it asks, as the Desktop App words it", () => {
    const [push, ...rest] = run([...start, [10, approvalRequested("r1")]], 10_000);

    expect(rest).toEqual([]);
    expect(push).toMatchObject({
      kind: "needs-you",
      hostId: "host-1",
      sessionId: "s1",
      requestId: "r1",
      category: "approval",
      title: "Claude Code needs you",
      subtitle: "studio · Fix the flaky test",
      body: "bun test apps/daemon",
      sentAt: 10,
    });
  });

  test("a question has the question category: no Approve or Deny buttons", () => {
    expect(run([...start, [10, approvalRequested("q1", "question")]], 0)[0]?.category).toBe(
      "question"
    );
  });

  test("nothing from before Synchronized pushes", () => {
    expect(
      run(
        [
          [0, snapshot()],
          [1, approvalRequested("r0")],
          [2, turnEnded("t0", "x")],
        ],
        10_000
      )
    ).toEqual([]);
  });

  test("a finished Turn pushes once its session stays settled for SETTLE_MS", () => {
    const sent = run([...start, [100, turnEnded("t1", "All green")]], 100_000);

    expect(sent.map((m) => [m.kind, m.title, m.subtitle, m.body, m.sentAt])).toEqual([
      [
        "turn-ended",
        "Claude Code finished a turn",
        "studio · Fix the flaky test",
        "All green",
        100 + SETTLE_MS,
      ],
    ]);
  });

  test("a failed Turn pushes as a failure, with its reply or a stand-in", () => {
    const sent = run(
      [...start, [100, turnFailed("t1", "Rate limited")], [10_000, turnFailed("t2", null)]],
      100_000
    );

    expect(sent.map((m) => [m.kind, m.title, m.body])).toEqual([
      ["turn-ended", "Claude Code's turn failed", "Rate limited"],
      ["turn-ended", "Claude Code's turn failed", FAILED_NO_REPLY],
    ]);
  });

  test("a Turn that starts within the settle (a continuation) cancels it; its own end pushes", () => {
    const sent = run(
      [
        ...start,
        [100, turnEnded("t1", "early")],
        [100 + SETTLE_MS - 1, turnStarted("t2")],
        [5_000, turnEnded("t2", "final")],
      ],
      100_000
    );

    expect(sent.map((m) => [m.body, m.sentAt])).toEqual([["final", 5_000 + SETTLE_MS]]);
  });

  test("with background tasks live the settle waits for the last one to finish", () => {
    const sent = run(
      [
        ...start,
        [50, backgroundTasks(1)],
        [100, turnEnded("t1", "waiting")],
        [20_000, backgroundTasks(0)],
      ],
      100_000
    );

    expect(sent.map((m) => m.sentAt)).toEqual([20_000 + SETTLE_MS]);
  });

  test("an agent's notify pushes at once as a notify, its host and session's title as the subtitle", () => {
    const [push, ...rest] = run([...start, [10, notified("n1", false)]], 10_000);

    expect(rest).toEqual([]);
    expect(push).toMatchObject({
      kind: "notify",
      sessionId: "s1",
      requestId: null,
      category: null,
      title: "Done",
      subtitle: "studio · Fix the flaky test",
      body: "All green",
    });
    expect(push?.constellationId).toBeNull();
  });

  test("an automatic notification is marked so, and names its Constellation for the tap", () => {
    let state: PlanState = emptyPlan;

    for (const item of [snapshot(), synchronized()])
      state = planItem(state, item, { ...host, now: 0 }).state;

    const { send } = planItem(state, notified("n2", true), { ...host, now: 5 });

    expect(send.map((p) => [p.automatic, p.message.kind, p.message.constellationId])).toEqual([
      [true, "notify", "c1"],
    ]);
  });

  test("a Lead Turn Polaris started for a digest ends without a push; the user's next one pushes", () => {
    const sent = run(
      [
        ...start,
        [10, turnStarted("digest")],
        [100, { digestTurn: "digest" }],
        [100, turnEnded("digest", "Dispatched B")],
        [20_000, turnStarted("t2")],
        [21_000, turnEnded("t2", "Merged A")],
      ],
      100_000
    );

    expect(sent.map((m) => m.body)).toEqual(["Merged A"]);
  });

  // The Host stream never carries AttemptStarted: the Snapshot's mark is what the plan sees.
  test("a worker the Snapshot marks pushes only its Needs You: no finished Turn or notify", () => {
    const sent = run(
      [
        [0, snapshot(workerSession)],
        [0, synchronized()],
        [10, turnStarted("t1")],
        [100, turnEnded("t1", "Claimed")],
        [200, notified("n1", false)],
        [300, approvalRequested("r1")],
      ],
      100_000
    );

    expect(sent.map((m) => [m.kind, m.sessionId, m.requestId])).toEqual([
      ["needs-you", "s1", "r1"],
    ]);
  });

  test("a session made as a worker is marked from its SessionCreated", () => {
    const sent = run(
      [
        [0, snapshot()],
        [0, synchronized()],
        [5, sessionCreated(workerSession)],
        [10, turnStarted("t1")],
        [100, turnEnded("t1", "Claimed")],
      ],
      100_000
    );

    expect(sent).toEqual([]);
  });
});

test("P9-10: attach push uses a category without Always here", () => {
  const request = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(approval("attach", "tool")),
    profileAttach: { pid: 42, command: "node app", runtime: "node", seconds: 5 },
  });

  const item = event(DomainEvent.cases.ApprovalRequested.make({ request }));
  expect(run([...start, [10, item]], 10000)[0]?.category).toBe("approval-once");
});

test("a push for a Grant asked each time has no Always here (ENG-1793)", () => {
  const request = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(approval("cancel")),
    kind: "grant",
    grant: {
      kind: "schedule",
      action: "schedules.cancel",
      targetSessionId: null,
      rememberable: false,
    },
  });

  const item = event(DomainEvent.cases.ApprovalRequested.make({ request }));
  expect(run([...start, [10, item]], 10000)[0]?.category).toBe("approval-once");
});

/** The body a phone shows for `fields`' request, planned and fitted to a wake as the notifier does. */
const shownFor = (fields: Partial<ApprovalRequest>) => {
  const request = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(approval("shown")),
    ...fields,
  });

  const item = event(DomainEvent.cases.ApprovalRequested.make({ request }));
  const [message] = run([...start, [10, item]], 10_000);

  if (message === undefined) throw new Error("a request pushes");

  return { request, ...fitPush(message) };
};

const LONG = "x".repeat(700);

test.each<[string, Partial<ApprovalRequest>]>([
  ...(["tool", "grant", "app", "headed-input"] as const).map(
    (kind): [string, Partial<ApprovalRequest>] => [
      `a ${kind}`,
      { kind, title: "Asks this", detail: "With this and that" },
    ]
  ),
  ["a request with no detail", { kind: "tool", title: "Read a.ts", detail: null }],
  ["a command", { title: "Push it", detail: "git push", commandText: "git push" }],
  ["a command of several lines", { title: "Write it", commandText: "cat <<X\na\nX" }],
  [
    "an attach, naming its process",
    {
      kind: "tool",
      title: "Profile Node process 42 for 5 s",
      detail: "node app\npid 42 · Node · profile for 5 s",
      profileAttach: { pid: 42, command: "node app", runtime: "node", seconds: 5 },
    },
  ],
])("the phone finds the request a push shows: %s (V-531)", (_, fields) => {
  const { request, body } = shownFor(fields);

  expect(showsRequest(body, request)).toBe(true);
});

test.each<[string, Partial<ApprovalRequest>]>([
  ["a long command", { kind: "command", title: "Run it", detail: LONG }],
  ["a long title without detail", { title: LONG, detail: null }],
  [
    "a whole command that can't fit the wake",
    { kind: "command", title: "执行", detail: "\u0000".repeat(600) },
  ],
])("a push cut by either limit has no approval buttons: %s (V-542, V-531)", (_, fields) => {
  const { request, body, category } = shownFor(fields);

  expect(body).toEndWith("…");
  expect([null, "question"]).toContain(category);
  expect(showsRequest(body, request)).toBe(false);
});

test("a command push shows the command, not a long description (V-542)", () => {
  const { request, body, category } = shownFor({
    kind: "command",
    title: LONG,
    detail: "bun test",
    commandText: "bun test",
  });

  expect(body).toBe("bun test");
  expect(category).toBe("approval");
  expect(showsRequest(body, request)).toBe(true);
});

test.each([
  ["300 characters", "x".repeat(300), true],
  ["301 characters", "x".repeat(301), false],
  ["6 lines", "echo ok\n".repeat(5) + "echo done", true],
  ["7 lines", "echo ok\n".repeat(6) + "echo done", false],
  ["a control character", "echo\tok", false],
  ["a format character", "echo \u202Eok", false],
  ["a character that was replaced", "echo \uFFFDok", false],
] as const)("a command push leaves %s without changing the body (V-542)", (_, command, allowed) => {
  const { request, body, category } = shownFor({ title: "Run a command", commandText: command });

  expect(body).toBe(command);
  expect(category).toBe(allowed ? "approval" : "question");
  expect(showsRequest(body, request)).toBe(allowed);
});

const WRITE: NonNullable<ApprovalRequest["dataWrite"]> = {
  target: new DataSourceApproval({
    sourceId: "db",
    sourceName: "db",
    engine: "postgres",
    host: "localhost",
    port: 5432,
    database: "app",
    user: "u",
  }),
  fingerprint: "one",
  queryId: "q",
  sql: "DELETE FROM items",
  reason: "Clean up",
  affected: 1,
  columns: [],
  before: [],
  after: [],
  note: "",
};

test.each<[string, Partial<ApprovalRequest>]>([
  ["a command its Harness didn't give (V-542)", { title: "Run a command", detail: "curl.dev" }],
  ["a command with part of it hidden (V-547)", { commandText: "echo [secret]", textExact: false }],
  ["a command from an older Daemon", { commandText: "git push", textExact: undefined }],
  ["a tool with part of its input hidden", { kind: "tool", title: "Use x", textExact: false }],
  ["a tool from an older Daemon", { kind: "tool", title: "Use x", textExact: undefined }],
  ["a grant that leaves out some of what it allows", { kind: "grant", textExact: undefined }],
  ["a file change, without its content (V-554)", { kind: "file-change", title: "Edit a.ts" }],
  ["a data write", { kind: "tool", title: "Run 1-row write", dataWrite: WRITE }],
  [
    "a tool with its end below blank lines",
    { kind: "tool", title: "Read a", detail: "\n\n\n\n\nrm b" },
  ],
  ["a grant longer than a notification shows", { kind: "grant", title: "x".repeat(301) }],
  ["a tool with a text-direction mark (V-554)", { kind: "tool", title: "Read \u202Egnp.a" }],
  ["a grant with a control character (V-554)", { kind: "grant", title: "Allow\u0007?" }],
  ["a question", { kind: "question", title: "Which branch?" }],
  ["a secret", { kind: "secret", title: "Key", detail: "db-1" }],
])("a push for %s opens the app and offers no Approve", (_, fields) => {
  const { request, body, category } = shownFor(fields);

  expect(category).toBe("question");
  expect(showsRequest(body, request)).toBe(false);
  expect(liveRequest(request, []).whole).toBe(false);
});

test("a cut that hides what the real push shows is no match (V-531)", () => {
  const { request, body } = shownFor({
    kind: "tool",
    title: "Run the tests",
    detail: "npm publish",
  });

  expect(body).toBe("Run the tests\nnpm publish");

  for (const forged of ["Run the tests", "Run the tests…", "Run the tests\n…"])
    expect(showsRequest(forged, request)).toBe(false);
});

test("fitting a Needs You push removes its buttons if the body changes (V-531)", () => {
  const message: PushMessage = {
    v: 1,
    kind: "needs-you",
    hostId: "0".repeat(36),
    hostName: "字".repeat(63),
    sessionId: "0".repeat(36),
    requestId: "0".repeat(36),
    category: "approval-once",
    title: "字".repeat(120),
    subtitle: "字".repeat(160),
    body: "字".repeat(600),
    at: new Date(0).toISOString(),
  };

  const { body, category } = fitPush(message);

  expect(body.endsWith("…")).toBe(true);
  expect(category).toBeNull();
});
