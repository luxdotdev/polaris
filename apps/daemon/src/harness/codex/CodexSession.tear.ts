import { ApprovalDecision, type PermissionMode, SessionId, TurnId } from "@polaris/protocol";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Exit, Scope, Stream } from "effect";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { HarnessEvent, type HarnessSession } from "../HarnessDriver.ts";
import { openSession } from "./CodexSession.ts";
import {
  activeServerTurns,
  createFakeServer,
  type FakeServer,
  TEAR_THREAD,
} from "./testing/fakeServer.testing.ts";
import { turn } from "./testing/session.ts";

interface CodexApp {
  readonly sched: EffectStepScheduler;
  readonly scope: Scope.Closeable;
  readonly session: HarnessSession;
  readonly server: FakeServer;
  readonly events: Array<HarnessEvent>;
  readonly openRequests: Array<{ readonly alias: string; readonly kind: string }>;
  readonly reqAliases: Map<string, string>;
  readonly reqByAlias: Map<string, Extract<HarnessEvent, { readonly _tag: "ApprovalRequested" }>>;
  readonly turnAliases: Map<string, string>;
  readonly requestedByPrompt: Map<string, { readonly model: string; readonly effort: string }>;
  readonly answeredAliases: Set<string>;
  /** Each sent prompt's `sendTurn` outcome: admitted, refused, or still starting. */
  readonly admissions: Map<string, "ok" | "err" | "pending">;
  permissionMode: PermissionMode;
  nextTurnSeq: number;
  nextReqAlias: number;
  nextExtTurnAlias: number;
}

const aliasRequest = (app: CodexApp, realId: string): string => {
  const existing = app.reqAliases.get(realId);

  if (existing !== undefined) return existing;
  const alias = `req_${app.nextReqAlias++}`;
  app.reqAliases.set(realId, alias);

  return alias;
};

const aliasTurn = (app: CodexApp, realId: string): string => {
  if (realId.startsWith("turn_")) return realId;
  const existing = app.turnAliases.get(realId);

  if (existing !== undefined) return existing;
  const alias = `ext_${app.nextExtTurnAlias++}`;
  app.turnAliases.set(realId, alias);

  return alias;
};

type Act =
  | { readonly op: "sendTurn"; readonly model: string; readonly effort: string }
  | { readonly op: "replyTurnStart" }
  | { readonly op: "replyCollab" }
  | { readonly op: "setMode"; readonly mode: PermissionMode }
  | { readonly op: "notifyTurnStarted"; readonly codexTurnId: string }
  | { readonly op: "notifyTurnCompleted"; readonly codexTurnId: string }
  | { readonly op: "notifyTuiTurn" }
  | { readonly op: "requestApproval"; readonly codexTurnId: string }
  | { readonly op: "emitAsyncQuestion"; readonly codexTurnId: string }
  | { readonly op: "respondApproval"; readonly alias: string }
  | { readonly op: "respondAsyncQuestion"; readonly alias: string }
  | { readonly op: "notifyResolved"; readonly rpcId: number };

interface Snap {
  readonly pendingTurnStarts: ReadonlyArray<string>;
  readonly pendingCollabs: number;
  readonly unstartedCodexTurns: ReadonlyArray<string>;
  readonly activeCodexTurns: ReadonlyArray<string>;
  readonly openRpcAliases: ReadonlyArray<string>;
  readonly openQuestionAliases: ReadonlyArray<string>;
  readonly resolvableRpcIds: ReadonlyArray<number>;
  readonly permissionMode: PermissionMode;
  readonly inFlightCodexTurns: number;
  readonly turnStartedIds: ReadonlyArray<string>;
  readonly turnEndedIds: ReadonlyArray<string>;
  readonly openedApprovalIds: ReadonlyArray<string>;
  readonly withdrawnApprovalIds: ReadonlyArray<string>;
  readonly answeredApprovalIds: ReadonlyArray<string>;
  readonly modelMismatches: ReadonlyArray<string>;
  readonly turnStartOverlap: number;
  readonly admissionMismatches: ReadonlyArray<string>;
  readonly planPolicyMismatches: ReadonlyArray<string>;
}

/** Every request's pick, the steered ones included, against what its Turn asked for. */
const modelMismatchesOf = (app: CodexApp): Array<string> =>
  app.server.turnStartRequests.flatMap((sent) => {
    const wanted = app.requestedByPrompt.get(sent.prompt);

    return wanted !== undefined && (sent.model !== wanted.model || sent.effort !== wanted.effort)
      ? [
          `${sent.codexTurnId}(${sent.prompt}): wanted ${wanted.model}/${wanted.effort}, got ${sent.model}/${sent.effort}`,
        ]
      : [];
  });

/** An admitted Turn sent exactly one `turn/start`; a refused one sent none. */
const admissionMismatchesOf = (app: CodexApp): Array<string> =>
  [...app.admissions].flatMap(([prompt, outcome]) => {
    const sent = app.server.turnStartRequests.filter((r) => r.prompt === prompt).length;
    const allowed = { ok: [1], err: [0], pending: [0, 1] }[outcome];

    return allowed.includes(sent) ? [] : [`${prompt}: ${outcome} with ${sent} turn/start requests`];
  });

/** A Turn started in plan collaboration mode carries plan's read-only policy. */
const planPolicyMismatchesOf = (app: CodexApp): Array<string> =>
  app.server.turnStartRequests.flatMap((r) =>
    r.collaboration === "plan" && r.approvalPolicy !== "untrusted"
      ? [`${r.prompt}: plan collaboration with ${r.approvalPolicy}`]
      : []
  );

const snapshotOf = (app: CodexApp): Snap => {
  const startedSet = new Set(app.server.startedTurns);

  const unstarted = app.server.sentTurnStarts.flatMap((t) =>
    !startedSet.has(t.codexTurnId) && !app.server.completedTurns.has(t.codexTurnId)
      ? [t.codexTurnId]
      : []
  );

  const active = app.server.startedTurns.filter((id) => !app.server.completedTurns.has(id));

  const turnStartedIds = app.events.flatMap((e) =>
    HarnessEvent.$is("TurnStarted")(e) ? [aliasTurn(app, String(e.turnId))] : []
  );

  const turnEndedIds = app.events.flatMap((e) =>
    HarnessEvent.$is("TurnEnded")(e) ? [aliasTurn(app, String(e.turnId))] : []
  );

  const openedApprovalIds = app.events.flatMap((e) =>
    HarnessEvent.$is("ApprovalRequested")(e) ? [aliasRequest(app, String(e.requestId))] : []
  );

  const withdrawnApprovalIds = app.events.flatMap((e) =>
    HarnessEvent.$is("ApprovalWithdrawn")(e) ? [aliasRequest(app, String(e.requestId))] : []
  );

  const inFlight = activeServerTurns(app.server);

  return {
    pendingTurnStarts: app.server.pendingTurnStarts.map((p) => p.codexTurnId),
    pendingCollabs: app.server.pendingCollabs.length,
    unstartedCodexTurns: unstarted,
    activeCodexTurns: active,
    openRpcAliases: app.openRequests.flatMap((r) => (r.kind !== "question" ? [r.alias] : [])),
    openQuestionAliases: app.openRequests.flatMap((r) => (r.kind === "question" ? [r.alias] : [])),
    resolvableRpcIds: app.server.approvals.flatMap((a) => (!a.resolved ? [a.rpcId] : [])),
    permissionMode: app.permissionMode,
    inFlightCodexTurns: inFlight.length,
    turnStartedIds,
    turnEndedIds,
    openedApprovalIds,
    withdrawnApprovalIds,
    answeredApprovalIds: [...app.answeredAliases],
    modelMismatches: modelMismatchesOf(app),
    turnStartOverlap: app.server.maxTurnStartOverlap(),
    admissionMismatches: admissionMismatchesOf(app),
    planPolicyMismatches: planPolicyMismatchesOf(app),
  };
};

const recordEvent = (app: CodexApp, event: HarnessEvent) => {
  app.events.push(event);

  if (HarnessEvent.$is("ApprovalRequested")(event)) {
    const alias = aliasRequest(app, String(event.requestId));
    app.reqByAlias.set(alias, event);
    app.openRequests.push({ alias, kind: event.kind });
  } else if (HarnessEvent.$is("ApprovalWithdrawn")(event)) {
    const alias = aliasRequest(app, String(event.requestId));
    const idx = app.openRequests.findIndex((r) => r.alias === alias);

    if (idx >= 0) app.openRequests.splice(idx, 1);
  }
};

const respondToRequest = (
  app: CodexApp,
  alias: string,
  kind: "rpc" | "async"
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const idx = app.openRequests.findIndex((r) => r.alias === alias);

    if (idx >= 0) app.openRequests.splice(idx, 1);
    const req = app.reqByAlias.get(alias);

    if (req === undefined) return "missing-request";

    if (kind === "rpc") {
      return yield* app.session
        .respond(req.requestId, ApprovalDecision.cases.Allow.make({ remember: false }))
        .pipe(
          Effect.tap(() => Effect.sync(() => app.answeredAliases.add(alias))),
          Effect.as("responded"),
          Effect.catch(() => Effect.succeed("respond-err"))
        );
    }

    return yield* Effect.andThen(
      Effect.yieldNow,
      app.session.respond(
        req.requestId,
        ApprovalDecision.cases.Answer.make({ text: `answer-${alias}` })
      )
    ).pipe(
      Effect.as("answered-async"),
      Effect.catch(() => Effect.succeed("answer-err")),
      Effect.forkIn(app.scope),
      Effect.as("forked-answer")
    );
  });

const performAction = (app: CodexApp, a: Act): Effect.Effect<string> => {
  switch (a.op) {
    case "sendTurn": {
      const turnId = TurnId.make(`turn_${app.nextTurnSeq++}`);
      const prompt = `prompt-${turnId}`;
      app.requestedByPrompt.set(prompt, { model: a.model, effort: a.effort });
      app.admissions.set(prompt, "pending");

      return Effect.andThen(
        Effect.yieldNow,
        app.session.sendTurn({
          turnId,
          prompt,
          attachments: [],
          model: a.model,
          effort: a.effort,
        })
      ).pipe(
        Effect.as("ok" as const),
        Effect.catch(() => Effect.succeed("err" as const)),
        Effect.tap((outcome) => Effect.sync(() => app.admissions.set(prompt, outcome))),
        Effect.forkIn(app.scope),
        Effect.as("forked-sendTurn")
      );
    }

    case "replyTurnStart":
      return Effect.sync(() => {
        app.server.replyTurnStart(0);

        return "replied-turnStart";
      });
    case "replyCollab":
      return Effect.sync(() => {
        app.server.replyCollab(0);

        return "replied-collab";
      });
    case "setMode":
      return app.session.setPermissionMode(a.mode).pipe(
        Effect.tap(() => Effect.sync(() => (app.permissionMode = a.mode))),
        Effect.as(`mode-${a.mode}`),
        Effect.catch(() => Effect.succeed("mode-err"))
      );
    case "notifyTurnStarted":
      return Effect.sync(() => {
        if (app.server.startedTurns.includes(a.codexTurnId)) return "already-started";
        app.server.startedTurns.push(a.codexTurnId);
        app.server.notify("turn/started", { threadId: TEAR_THREAD, turn: turn(a.codexTurnId) });

        return "notified-turnStarted";
      });
    case "notifyTurnCompleted":
      return Effect.sync(() => {
        if (app.server.completedTurns.has(a.codexTurnId)) return "already-completed";
        app.server.completedTurns.add(a.codexTurnId);
        app.server.notify("turn/completed", {
          threadId: TEAR_THREAD,
          turn: turn(a.codexTurnId, "completed"),
        });

        return "notified-turnCompleted";
      });
    case "notifyTuiTurn":
      return Effect.sync(() =>
        app.server.startTuiTurn() === null ? "tui-busy" : "notified-tuiTurn"
      );
    case "requestApproval":
      return Effect.sync(() => {
        app.server.requestApproval(a.codexTurnId);

        return "requested-approval";
      });
    case "emitAsyncQuestion":
      return Effect.sync(() => {
        app.server.emitAsyncQuestion(a.codexTurnId);

        return "emitted-asyncQuestion";
      });
    case "respondApproval":
      return respondToRequest(app, a.alias, "rpc");
    case "respondAsyncQuestion":
      return respondToRequest(app, a.alias, "async");
    case "notifyResolved":
      return Effect.sync(() => {
        const idx = app.server.approvals.findIndex((item) => item.rpcId === a.rpcId);

        if (idx < 0 || app.server.approvals[idx]!.resolved) return "already-resolved";
        const found = app.server.approvals[idx]!;
        app.server.approvals[idx] = { ...found, resolved: true };
        app.server.notify("serverRequest/resolved", { threadId: TEAR_THREAD, requestId: a.rpcId });

        return "notified-resolved";
      });
  }
};

const codex = host<CodexApp, Act, string, Snap>({
  open: async () => {
    const sched = new EffectStepScheduler({ maxOpsBeforeYield: 3 });
    const server = createFakeServer();
    const events: Array<HarnessEvent> = [];
    const openRequests: CodexApp["openRequests"] = [];

    const { scope, session } = await sched.runNow(
      Effect.gen(function* () {
        const scope = yield* Scope.make();

        const session = yield* openSession(
          {
            appServer: server.appServer,
            codexPath: "/opt/codex/bin/codex",
            clientVersion: "0.1.0",
            planLimits: null,
          },
          {
            sessionId: SessionId.make("s1"),
            cwd: "/repo",
            permissionMode: "supervised",
            model: "gpt-5",
            effort: "low",
            resumeCursor: null,
          }
        ).pipe(Scope.provide(scope));

        return { scope, session };
      })
    );

    const app: CodexApp = {
      sched,
      scope,
      session,
      server,
      events,
      openRequests,
      reqAliases: new Map(),
      reqByAlias: new Map(),
      turnAliases: new Map(),
      requestedByPrompt: new Map(),
      answeredAliases: new Set(),
      admissions: new Map(),
      permissionMode: "supervised",
      nextTurnSeq: 1,
      nextReqAlias: 1,
      nextExtTurnAlias: 1,
    };

    await sched.runNow(
      session.events.pipe(
        Stream.runForEach((e) => Effect.sync(() => recordEvent(app, e))),
        Effect.forkIn(scope),
        Effect.asVoid
      )
    );
    await sched.settle();

    return app;
  },
  scheduler: (app) => app.sched,
  act: (app, action) => app.sched.run(performAction(app, action), action.op),
  observe: (app) => snapshotOf(app),
  close: async (app) => {
    app.server.close();
    await app.sched
      .runNow(Scope.close(app.scope, Exit.void))
      .catch(function ignoreCloseFailure() {});
  },
});

const checkTurnBounds = (snap: Snap) => {
  assert(
    snap.inFlightCodexTurns <= 1,
    "at-most-one-codex-turn-in-flight",
    `inFlight=${snap.inFlightCodexTurns} pending=${snap.pendingTurnStarts.join(",")} active=${snap.activeCodexTurns.join(",")}`
  );

  assert(
    snap.modelMismatches.length === 0,
    "turn-start-matches-chosen-model",
    snap.modelMismatches.join("; ")
  );

  assert(
    snap.turnStartOverlap <= 1,
    "one-turn-start-rpc-at-a-time",
    `${snap.turnStartOverlap} turn/start requests awaited a reply at once`
  );

  assert(
    snap.admissionMismatches.length === 0,
    "admitted-turns-send-one-turn-start",
    snap.admissionMismatches.join("; ")
  );

  assert(
    snap.planPolicyMismatches.length === 0,
    "plan-collaboration-starts-read-only",
    snap.planPolicyMismatches.join("; ")
  );
};

const checkTurnAndApprovalEvents = (snap: Snap) => {
  const startedCounts = new Map<string, number>();

  for (const id of snap.turnStartedIds) startedCounts.set(id, (startedCounts.get(id) ?? 0) + 1);

  for (const [id, count] of startedCounts)
    assert(count === 1, "one-turn-started-per-turn", `turn ${id} started ${count} times`);

  const endedCounts = new Map<string, number>();

  for (const id of snap.turnEndedIds) {
    assert(startedCounts.has(id), "turn-ended-after-started", `turn ${id} ended without start`);
    endedCounts.set(id, (endedCounts.get(id) ?? 0) + 1);
  }

  for (const [id, count] of endedCounts) {
    assert(count === 1, "one-turn-ended-per-turn", `turn ${id} ended ${count} times`);
  }

  const openedSet = new Set(snap.openedApprovalIds);
  const answeredSet = new Set(snap.answeredApprovalIds);
  const withdrawnSet = new Set<string>();

  for (const id of snap.withdrawnApprovalIds) {
    assert(openedSet.has(id), "withdrawn-was-opened", `withdrawn unknown approval ${id}`);
    assert(!withdrawnSet.has(id), "withdrawn-at-most-once", `approval ${id} withdrawn twice`);
    assert(
      !answeredSet.has(id),
      "no-withdrawn-after-answered",
      `approval ${id} withdrawn after respond`
    );
    withdrawnSet.add(id);
  }
};

export default test<Act, undefined, { codex: typeof codex }>({
  id: "codex-session-turns",
  maxSteps: 14,
  concurrency: 2,
  hosts: { codex },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.codex;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "sendTurn", model: "gpt-5", effort: "low" }, 2),
      choice<Act>({ op: "sendTurn", model: "gpt-5-mini", effort: "high" }, 2),
      choice<Act>({ op: "setMode", mode: s.permissionMode === "plan" ? "auto-edits" : "plan" }, 1),
    ];

    if (s.pendingTurnStarts.length > 0) out.push(choice<Act>({ op: "replyTurnStart" }, 3));

    if (s.pendingCollabs > 0) out.push(choice<Act>({ op: "replyCollab" }, 3));

    if (s.inFlightCodexTurns === 0) out.push(choice<Act>({ op: "notifyTuiTurn" }, 1));

    for (const id of s.unstartedCodexTurns)
      out.push(choice<Act>({ op: "notifyTurnStarted", codexTurnId: id }, 3));

    for (const id of s.activeCodexTurns) {
      out.push(choice<Act>({ op: "notifyTurnCompleted", codexTurnId: id }, 2));
      out.push(choice<Act>({ op: "requestApproval", codexTurnId: id }, 1));
      out.push(choice<Act>({ op: "emitAsyncQuestion", codexTurnId: id }, 2));
    }

    for (const alias of s.openRpcAliases)
      out.push(choice<Act>({ op: "respondApproval", alias }, 2));

    for (const alias of s.openQuestionAliases)
      out.push(choice<Act>({ op: "respondAsyncQuestion", alias }, 3));

    for (const rpcId of s.resolvableRpcIds)
      out.push(choice<Act>({ op: "notifyResolved", rpcId }, 2));

    return out;
  },
  act(w, a) {
    w.hosts.codex.send(a);
  },
  check(w) {
    checkTurnBounds(w.snapshots.codex);
    checkTurnAndApprovalEvents(w.snapshots.codex);
  },
});
