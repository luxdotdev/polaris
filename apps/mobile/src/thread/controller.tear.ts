import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  ApprovalDecision,
  type Command,
  type CommandId,
  DomainEvent,
  RequestId,
  TurnId,
} from "@polaris/protocol";
import { Effect, Exit, Predicate, Scope } from "effect";
import {
  droppedSend,
  lostAnswer,
  openThread,
  type ThreadController,
  type ThreadState,
} from "./controller.ts";
import {
  ended,
  event,
  type FakeHost,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- Tear model test importing test-only fake Host
  makeFakeHost,
  request,
  sessionId,
  snapshot,
  started,
  stateChanged,
  turn,
} from "./daemon.testing.ts";
import { MISSED_STEER } from "./outbox.ts";
import { requestKey } from "./requests.ts";
import { daemonThreadSource } from "./source.ts";

type Act =
  | { readonly op: "submit"; readonly fault?: "refuse" | "drop" }
  | { readonly op: "queue" }
  | { readonly op: "sendAgain" }
  | { readonly op: "editSteer" }
  | { readonly op: "startTurn" }
  | { readonly op: "endTurn" }
  | { readonly op: "holdDispatches" }
  | { readonly op: "releaseDispatches" }
  | { readonly op: "goAway" }
  | { readonly op: "comeBack" }
  | { readonly op: "openSecret" }
  | { readonly op: "resolveSecret" }
  | { readonly op: "respond" }
  | { readonly op: "provideSecret" };

interface MessageCount {
  readonly text: string;
  readonly composer: number;
  readonly queued: number;
  readonly failed: number;
  readonly hostIds: number;
  readonly ambiguousOrMissed: boolean;
}

interface Snap {
  readonly composerEmpty: boolean;
  readonly turnWorking: boolean;
  readonly hasFailedSend: boolean;
  readonly hasFailedSteer: boolean;
  readonly queuedCount: number;
  readonly dispatchesHeld: boolean;
  readonly away: boolean;
  readonly secretOpen: boolean;
  readonly answeringCount: number;
  readonly duplicateAnsweringSeen: boolean;
  readonly clearedWhileInflight: boolean;
  readonly messages: ReadonlyArray<MessageCount>;
}

interface ThreadHarness {
  readonly scope: Scope.Closeable;
  readonly host: FakeHost;
  readonly thread: ThreadController;
  readonly typed: Array<string>;
  readonly ambiguousOrMissed: Set<string>;
  readonly pendingActions: Array<Promise<unknown>>;
  msgSeq: number;
  sequence: number;
  turnIndex: number;
  working: boolean;
  dispatchesHeld: boolean;
  away: boolean;
  secretOpen: boolean;
  activeRequestOps: number;
  duplicateAnsweringSeen: boolean;
  clearedWhileInflight: boolean;
}

const SECRET_REQ_ID = RequestId.make("req-secret-1");

const SECRET_REQ = { id: SECRET_REQ_ID, sessionId };

const SECRET_KEY = requestKey(SECRET_REQ);

const commandText = (command: Command): string | null => {
  if (Predicate.isTagged(command, "SendTurn")) return command.prompt;

  if (Predicate.isTagged(command, "Steer")) return command.text;

  return null;
};

const yieldTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Resolves once `ok` holds, checked on each change and every few ms (a held Host changes nothing). */
const waitUntil = (thread: ThreadController, ok: (s: ThreadState) => boolean): Promise<void> =>
  new Promise((resolve, reject) => {
    if (ok(thread.get())) return resolve();

    const done = () => {
      clearTimeout(timer);
      clearInterval(poll);
      stop();
    };

    const check = () => {
      if (!ok(thread.get())) return;
      done();
      resolve();
    };

    const timer = setTimeout(() => {
      done();
      reject(new Error(`timed out waiting for controller state: ${JSON.stringify(thread.get())}`));
    }, 2_000);

    const poll = setInterval(check, 5);
    const stop = thread.subscribe(check);
  });

/** Dispatches held or the Host away, maybe by an action in the same round: nothing more answers. */
const quiet = (h: ThreadHarness) => h.dispatchesHeld || h.away;

const recordDroppedFollowUps = (h: ThreadHarness, s: ThreadState): void => {
  if (s.error !== lostAnswer("test-host")) return;
  const byText = hostIdsByText(h);

  for (const q of s.queued) {
    const trimmed = q.text.trim();

    if ((byText.get(trimmed)?.size ?? 0) > 0) h.ambiguousOrMissed.add(trimmed);
  }
};

const recordPostStep = (h: ThreadHarness): void => {
  const s = h.thread.get();

  if (h.activeRequestOps > 0 && !s.answering.includes(SECRET_KEY)) h.clearedWhileInflight = true;

  for (const e of s.sends)
    if (e.status === "failed" && e.error === droppedSend("test-host"))
      h.ambiguousOrMissed.add(e.text);

  for (const e of s.steers)
    if (e.status === "failed" && (e.error === MISSED_STEER || e.error === lostAnswer("test-host")))
      h.ambiguousOrMissed.add(e.text);

  recordDroppedFollowUps(h, s);
};

const settleAll = async (h: ThreadHarness): Promise<void> => {
  if (h.dispatchesHeld || h.away) {
    await yieldTick();
    recordPostStep(h);

    return;
  }

  if (h.pendingActions.length > 0) {
    const batch = h.pendingActions.splice(0);
    await Promise.all(batch);
  }

  await waitUntil(h.thread, (s) => quiet(h) || !s.sends.some((e) => e.status === "sending"));
  await waitUntil(h.thread, (s) => quiet(h) || !s.steers.some((e) => e.status === "sending"));
  await yieldTick();
  await yieldTick();
  recordPostStep(h);
};

const openHarness = async (): Promise<ThreadHarness> => {
  const scope = Effect.runSync(Scope.make());
  const fake = await Effect.runPromise(makeFakeHost().pipe(Scope.provide(scope)));
  const source = daemonThreadSource({ live: fake.live, capabilities: new Set(["session.steer"]) });
  const thread = openThread(source, sessionId, { hostName: "test-host" });

  const h: ThreadHarness = {
    scope,
    host: fake,
    thread,
    typed: [],
    ambiguousOrMissed: new Set(),
    pendingActions: [],
    msgSeq: 0,
    sequence: 1,
    turnIndex: 0,
    working: false,
    dispatchesHeld: false,
    away: false,
    secretOpen: false,
    activeRequestOps: 0,
    duplicateAnsweringSeen: false,
    clearedWhileInflight: false,
  };

  thread.subscribe(() => {
    const ans = thread.get().answering;

    if (new Set(ans).size < ans.length) h.duplicateAnsweringSeen = true;
  });

  await Effect.runPromise(fake.push(snapshot([{ turn: turn(0) }])));
  await waitUntil(thread, (s) => s.fold !== null);

  return h;
};

const closeHarness = async (h: ThreadHarness): Promise<void> => {
  if (h.away) {
    h.away = false;
    await Effect.runPromise(h.host.comeBack());
  }

  if (h.dispatchesHeld) {
    h.dispatchesHeld = false;
    await Effect.runPromise(h.host.releaseDispatches());
  }

  h.thread.dispose();
  await Effect.runPromise(Scope.close(h.scope, Exit.void));
};

const hostIdsByText = (h: ThreadHarness): Map<string, Set<CommandId>> => {
  const byText = new Map<string, Set<CommandId>>();

  for (let i = 0; i < h.host.commands.length; i++) {
    const cmd = h.host.commands[i];
    const id = h.host.commandIds[i];

    if (cmd === undefined || id === undefined) continue;
    const text = commandText(cmd);

    if (text === null) continue;
    const ids = byText.get(text) ?? new Set<CommandId>();
    ids.add(id);
    byText.set(text, ids);
  }

  return byText;
};

const observeHarness = (h: ThreadHarness): Snap => {
  const s = h.thread.get();
  const byText = hostIdsByText(h);

  const messages: Array<MessageCount> = h.typed.map((text) => {
    const composer = s.text.trim() === text ? 1 : 0;
    const inQueued = s.queued.filter((q) => q.text.trim() === text).length;

    const inSendsPending = s.sends.filter(
      (e) => e.text === text && (e.status === "queued" || e.status === "sending")
    ).length;

    const inSteersPending = s.steers.filter(
      (e) => e.text === text && e.status === "sending"
    ).length;

    const failedSends = s.sends.filter((e) => e.text === text && e.status === "failed");
    const failedSteers = s.steers.filter((e) => e.text === text && e.status === "failed");

    return {
      text,
      composer,
      queued: inQueued + inSendsPending + inSteersPending,
      failed: failedSends.length + failedSteers.length,
      hostIds: byText.get(text)?.size ?? 0,
      ambiguousOrMissed: h.ambiguousOrMissed.has(text),
    };
  });

  return {
    composerEmpty: s.text === "",
    turnWorking: h.working,
    hasFailedSend: s.sends.some((e) => e.status === "failed"),
    hasFailedSteer: s.steers.some(
      (e) =>
        e.status === "failed" && e.error !== MISSED_STEER && e.error !== lostAnswer("test-host")
    ),
    queuedCount: s.queued.length,
    dispatchesHeld: h.dispatchesHeld,
    away: h.away,
    secretOpen: h.secretOpen,
    answeringCount: s.answering.length,
    duplicateAnsweringSeen: h.duplicateAnsweringSeen,
    clearedWhileInflight:
      h.clearedWhileInflight || (h.activeRequestOps > 0 && !s.answering.includes(SECRET_KEY)),
    messages,
  };
};

const runSubmitAction = async (
  h: ThreadHarness,
  fault: "refuse" | "drop" | undefined
): Promise<void> => {
  if (h.thread.get().text !== "") return;
  const text = `m${++h.msgSeq}`;
  h.typed.push(text);

  if (fault === "refuse") h.host.refuseNext("busy");

  if (fault === "drop") h.host.dropNextAnswer();
  h.thread.type(text);
  const p = h.thread.submit();

  if (h.dispatchesHeld || h.away) h.pendingActions.push(p);
  else await p;
  await settleAll(h);
};

const runTurnAction = async (h: ThreadHarness, kind: "startTurn" | "endTurn"): Promise<void> => {
  if (kind === "startTurn") {
    if (h.working) return;
    h.turnIndex += 1;
    h.working = true;
    const s1 = ++h.sequence;
    const s2 = ++h.sequence;
    await Effect.runPromise(
      h.host.push(started(s1, turn(h.turnIndex, { status: "working", endedAt: null })))
    );
    await Effect.runPromise(h.host.push(stateChanged(s2, "working")));
    await waitUntil(h.thread, (s) => (s.fold?.sequence ?? 0) >= s2);

    return;
  }

  if (!h.working) return;
  h.working = false;
  const s1 = ++h.sequence;
  const s2 = ++h.sequence;
  await Effect.runPromise(h.host.push(ended(s1, turn(h.turnIndex))));
  await Effect.runPromise(h.host.push(stateChanged(s2, "idle")));
  await waitUntil(h.thread, (s) => (s.fold?.sequence ?? 0) >= s2);
  await settleAll(h);
};

const runNetworkAction = async (
  h: ThreadHarness,
  op: "holdDispatches" | "releaseDispatches" | "goAway" | "comeBack"
): Promise<void> => {
  if (op === "holdDispatches") {
    if (h.dispatchesHeld) return;
    h.dispatchesHeld = true;
    h.host.holdDispatches();

    return;
  }

  if (op === "releaseDispatches") {
    if (!h.dispatchesHeld) return;
    h.dispatchesHeld = false;
    await Effect.runPromise(h.host.releaseDispatches());
    await settleAll(h);

    return;
  }

  if (op === "goAway") {
    if (h.away) return;
    h.away = true;
    h.host.goAway();
    h.thread.hostLive(false);

    return;
  }

  if (!h.away) return;
  h.away = false;
  await Effect.runPromise(h.host.comeBack());
  h.thread.hostLive(true);
  await settleAll(h);
};

const runSecretAction = async (
  h: ThreadHarness,
  op: "openSecret" | "resolveSecret" | "respond" | "provideSecret"
): Promise<void> => {
  if (op === "openSecret") {
    if (h.secretOpen) return;
    h.secretOpen = true;
    const seq = ++h.sequence;

    const req = request({
      id: SECRET_REQ_ID,
      turnId: TurnId.make(`t-${h.turnIndex}`),
      kind: "secret",
      title: "API key",
    });

    await Effect.runPromise(
      h.host.push(event(seq, DomainEvent.cases.ApprovalRequested.make({ request: req })))
    );
    await waitUntil(h.thread, (s) => (s.fold?.sequence ?? 0) >= seq);

    return;
  }

  if (op === "resolveSecret") {
    if (!h.secretOpen) return;
    h.secretOpen = false;
    const seq = ++h.sequence;
    await Effect.runPromise(
      h.host.push(
        event(
          seq,
          DomainEvent.cases.ApprovalResolved.make({
            sessionId,
            requestId: SECRET_REQ_ID,
            decision: ApprovalDecision.cases.Deny.make({ reason: null }),
            resolvedBy: "phone",
          })
        )
      )
    );
    await waitUntil(h.thread, (s) => (s.fold?.sequence ?? 0) >= seq);
    await settleAll(h);

    return;
  }

  const run =
    op === "respond"
      ? () => h.thread.respond(SECRET_REQ, ApprovalDecision.cases.Deny.make({ reason: null }))
      : () => h.thread.provideSecret(SECRET_REQ, "secret-token-1");

  h.activeRequestOps += 1;

  const p = run().finally(() => {
    h.activeRequestOps -= 1;
  });

  if (h.dispatchesHeld || h.away) {
    h.pendingActions.push(p);
    await yieldTick();
  } else {
    await p;
    await settleAll(h);
  }
};

const runAction = async (h: ThreadHarness, a: Act): Promise<void> => {
  if (a.op === "submit") return runSubmitAction(h, a.fault);

  if (a.op === "queue") {
    if (h.thread.get().text !== "") return;
    const text = `m${++h.msgSeq}`;
    h.typed.push(text);
    h.thread.type(text);
    h.thread.queue();
    await settleAll(h);

    return;
  }

  if (a.op === "sendAgain") {
    const failed = h.thread.get().sends.find((e) => e.status === "failed");

    if (failed === undefined) return;
    h.thread.sendAgain(failed.id);
    await settleAll(h);

    return;
  }

  if (a.op === "editSteer") {
    const failed = h.thread
      .get()
      .steers.find(
        (e) =>
          e.status === "failed" && e.error !== MISSED_STEER && e.error !== lostAnswer("test-host")
      );

    if (failed === undefined || h.thread.get().text !== "") return;
    h.thread.editSteer(failed.id);

    return;
  }

  if (a.op === "startTurn" || a.op === "endTurn") return runTurnAction(h, a.op);

  if (
    a.op === "openSecret" ||
    a.op === "resolveSecret" ||
    a.op === "respond" ||
    a.op === "provideSecret"
  )
    return runSecretAction(h, a.op);

  return runNetworkAction(h, a.op);
};

const threadHost = host<ThreadHarness, Act, Snap, Snap>({
  open: openHarness,
  act: async (h, a) => {
    await runAction(h, a);

    return observeHarness(h);
  },
  round: async (h, actions) => {
    await Promise.all(actions.map((a) => runAction(h, a)));
    await settleAll(h);
    const snap = observeHarness(h);

    return actions.map(() => snap);
  },
  observe: (h) => observeHarness(h),
  close: closeHarness,
});

export default test<Act, undefined, { thread: typeof threadHost }>({
  id: "mobile-thread-controller",
  maxSteps: 16,
  concurrency: 3,
  hosts: { thread: threadHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.thread;
    const list: Choice<Act>[] = [];

    if (s.composerEmpty) {
      list.push(choice<Act>({ op: "submit" }, 2));
      list.push(choice<Act>({ op: "submit", fault: "refuse" }));
      list.push(choice<Act>({ op: "submit", fault: "drop" }));
      list.push(choice<Act>({ op: "queue" }, 2));
    }

    if (s.hasFailedSend) list.push(choice<Act>({ op: "sendAgain" }, 2));

    if (s.hasFailedSteer && s.composerEmpty) list.push(choice<Act>({ op: "editSteer" }, 2));

    if (!s.turnWorking) list.push(choice<Act>({ op: "startTurn" }, 2));
    else list.push(choice<Act>({ op: "endTurn" }, 2));

    if (!s.dispatchesHeld) list.push(choice<Act>({ op: "holdDispatches" }, 2));
    else list.push(choice<Act>({ op: "releaseDispatches" }, 3));

    if (!s.away) list.push(choice<Act>({ op: "goAway" }));
    else list.push(choice<Act>({ op: "comeBack" }, 2));

    if (!s.secretOpen) list.push(choice<Act>({ op: "openSecret" }));
    else {
      list.push(choice<Act>({ op: "provideSecret" }));
      list.push(choice<Act>({ op: "respond" }));
      list.push(choice<Act>({ op: "resolveSecret" }, 2));
    }

    return list;
  },
  act(w, a) {
    w.hosts.thread.send(a);
  },
  check(w) {
    const s = w.snapshots.thread;

    assert(!s.duplicateAnsweringSeen, "answering-once-per-request");
    assert(!s.clearedWhileInflight, "answering-held-while-inflight");

    if (s.dispatchesHeld || s.away) return;

    assert(s.answeringCount === 0, "answering-empty-at-quiet", `answering=${s.answeringCount}`);

    for (const m of s.messages) {
      assert(m.hostIds <= 1, "message-at-most-once-on-host", `${m.text}: hostIds=${m.hostIds}`);
      const total = m.composer + m.queued + m.failed + m.hostIds;

      assert(
        total > 0,
        "message-never-lost",
        `${m.text}: not in the composer, queue or on the Host`
      );

      if (!m.ambiguousOrMissed)
        assert(
          total === 1,
          "message-accounted-once",
          `${m.text}: composer=${m.composer} queued=${m.queued} failed=${m.failed} host=${m.hostIds}`
        );
    }
  },
});
