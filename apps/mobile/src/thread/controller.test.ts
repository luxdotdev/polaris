import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  ApprovalDecision,
  type ApprovalRequest,
  Attachment,
  AttachmentId,
  Command,
  DomainEvent,
  Sequence,
  SessionId,
  SessionStreamItem,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import {
  droppedSend,
  lostAnswer,
  type ThreadController,
  type ThreadState,
  openThread,
} from "./controller.ts";
import {
  at,
  checkpoint,
  ended,
  event,
  type FakeHost,
  type FakeHostOptions,
  finding,
  makeFakeHost,
  request,
  sessionId,
  snapshot,
  started,
  stateChanged,
  summaryAt,
  turn,
} from "./daemon.testing.ts";
import { requestKey } from "./requests.ts";
import { daemonThreadSource } from "./source.ts";
import { makeThreadRegistry } from "./threads.ts";
import { until, untilContinuity, WAITING_TEST_MS } from "./until.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

const ALL = new Set([
  "session.steer",
  "session.continuity",
  "review.risk-summary",
  "session.turn-paging",
]);

const allow = ApprovalDecision.cases.Allow.make({ remember: false });

const withThread = (
  run: (host: FakeHost, thread: ThreadController) => Effect.Effect<void>,
  options: FakeHostOptions & { readonly capabilities?: ReadonlySet<string> } = {}
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost(options);

        const source = daemonThreadSource({
          live: host.live,
          capabilities: options.capabilities ?? ALL,
        });

        const thread = openThread(source, sessionId, { draftDelayMs: 10, hostName: "attic-rpi" });

        yield* Effect.ensuring(
          run(host, thread),
          Effect.sync(() => thread.dispose())
        );
      })
    )
  );

const working = turn(1, { status: "working", endedAt: null });

describe("drafts follow the session", () => {
  test("'Draft saved' shows only once the Host acknowledges the write", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* untilContinuity(host, thread);
        host.holdSaves();
        const shown: Array<ThreadState["draftStatus"]> = [];
        thread.subscribe(() => shown.push(thread.get().draftStatus));
        thread.type("Read the token from the env");
        yield* until(thread, () => host.saveCalls() === 1);
        expect(thread.get().draftStatus).toBe("saving");
        expect(shown).not.toContain("saved");
        yield* host.release();
        yield* until(thread, (s) => s.draftStatus === "saved");
      })
    ));

  test("a draft saved on another Client replaces the phone's idle composer", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* untilContinuity(host, thread);
        yield* host.saveElsewhere("typed on the Mac");
        yield* until(thread, (s) => s.text === "typed on the Mac");
      })
    ));

  test("a draft that failed to save is written again when the Host reconnects", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* untilContinuity(host, thread);
        host.failNextSave();
        thread.type("written offline");
        yield* until(thread, (s) => s.draftStatus === "unsaved");

        thread.reconnected();
        yield* until(thread, (s) => s.draftStatus === "saved");
      })
    ));

  test("a Host without continuity never claims a draft is saved", () =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(snapshot([{ turn: turn(0) }]));
          yield* until(thread, (s) => s.fold !== null);
          const shown: Array<ThreadState["draftStatus"]> = [];
          thread.subscribe(() => shown.push(thread.get().draftStatus));
          thread.type("not synced");
          // Sending writes the draft out at once, so by its answer any save would have shown.
          yield* Effect.promise(() => thread.submit());
          yield* until(thread, (s) => s.sends[0]?.status === "sent");
          expect(shown.length).toBeGreaterThan(0);
          expect(shown.filter((status) => status !== null)).toEqual([]);
          expect(host.saveCalls()).toBe(0);
        }),
      { capabilities: new Set(["session.steer"]) }
    ));
});

describe("read position", () => {
  test("reports the newest ended Turn on screen, skips a working one, and never goes back", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }, { turn: working }], { state: "working" }));
        yield* untilContinuity(host, thread);
        thread.seen(["t-0", "t-1"]);
        yield* until(thread, () => host.reads.length > 0);

        yield* host.push(ended(2, turn(1)));
        yield* until(thread, (s) => s.fold?.sequence === 2);
        thread.seen(["t-0", "t-1"]);
        yield* until(thread, () => host.reads.includes(1));
        thread.seen(["t-0"]);

        yield* host.push(started(3, turn(2, { status: "working", endedAt: null })));
        yield* host.push(ended(4, turn(2)));
        yield* until(thread, (s) => s.fold?.sequence === 4);
        thread.seen(["t-2"]);
        yield* until(thread, () => host.reads.includes(2));
        expect(host.reads).toEqual([0, 1, 2]);
      })
    ));
});

describe("send, steer, queue", () => {
  test("Send steers the Turn in flight when the Host can steer", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("use the env var");
        yield* Effect.promise(() => thread.submit());
        expect(host.commands.map((c) => c._tag)).toEqual(["Steer"]);
        expect(thread.get().text).toBe("");
      })
    ));

  test("Stop names the Turn on screen, so the Host can refuse it for a Turn that ended", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        yield* Effect.promise(() => thread.interrupt());

        expect(host.commands).toEqual([
          Command.cases.Interrupt.make({ sessionId, turnId: working.id }),
        ]);
      })
    ));

  test("a steer whose answer is lost names the host, never the transport's error", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("use the env var");
        host.dropNextAnswer();
        yield* Effect.promise(() => thread.submit());
        const [lost] = (yield* until(thread, (s) => s.steers[0]?.status === "failed")).steers;
        expect(lost?.error).toBe(lostAnswer("attic-rpi"));
      })
    ));

  test("a queued follow-up goes as the next Turn only after the Turn in flight ends", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("then rerun the tests");
        thread.queue();
        // A follow-up leaves the queue as a feed event is folded: this one mustn't send it.
        yield* host.push(stateChanged(2, "working"));
        yield* until(thread, (s) => s.fold?.sequence === 2);
        expect(thread.get().queued).toEqual([{ text: "then rerun the tests", attachments: [] }]);
        expect(host.commands).toEqual([]);

        yield* host.push(ended(3, turn(1)));
        yield* host.push(stateChanged(4, "idle"));
        yield* until(thread, () => host.commands.length > 0);
        const sent = host.commands[0];
        expect(Predicate.isTagged(sent, "SendTurn") && sent.prompt).toBe("then rerun the tests");
      })
    ));

  const shot = new Attachment({
    id: AttachmentId.make("att-1"),
    name: "shot.png",
    mimeType: "image/png",
    size: 10,
    hostPath: "/staging/att-1/shot.png",
    width: 4,
    height: 3,
  });

  test.each([
    ["the Host lacks session.steer-attachments", ALL, true],
    [
      "the Harness doesn't take files in a steer",
      new Set([...ALL, "session.steer-attachments"]),
      false,
    ],
  ])("Send with attachments waits for the Turn in flight when %s", (_, capabilities, harness) =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(snapshot([{ turn: working }], { state: "working" }));
          yield* until(thread, (s) => s.fold !== null);
          thread.type("use this screenshot");
          expect(yield* Effect.promise(() => thread.submit([shot], harness))).toBe(true);
          yield* host.push(stateChanged(2, "working"));
          yield* until(thread, (s) => s.fold?.sequence === 2);
          expect(thread.get().queued).toHaveLength(1);
          expect(host.commands).toEqual([]);

          yield* host.push(ended(3, turn(1)));
          yield* host.push(stateChanged(4, "idle"));
          yield* until(thread, () => host.commands.length > 0);
          expect(host.commands[0]).toEqual(
            Command.cases.SendTurn.make({
              sessionId,
              prompt: "use this screenshot",
              attachments: [shot.id],
            })
          );
        }),
      { capabilities }
    )
  );

  test("Send with attachments steers with them where the Host and Harness take them", () =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(snapshot([{ turn: working }], { state: "working" }));
          yield* until(thread, (s) => s.fold !== null);
          thread.type("use this screenshot");
          expect(yield* Effect.promise(() => thread.submit([shot], true))).toBe(true);
          expect(host.commands).toEqual([
            Command.cases.Steer.make({
              sessionId,
              text: "use this screenshot",
              attachments: [shot.id],
            }),
          ]);
          expect(thread.get().queued).toEqual([]);

          // One that doesn't land gives its files back with its text, to send again.
          yield* host.push(ended(2, turn(1)));
          const failed = yield* until(thread, (s) => s.steers[0]?.status === "failed");
          expect(thread.editSteer(failed.steers[0]?.id ?? "")).toEqual([shot]);
        }),
      { capabilities: new Set([...ALL, "session.steer-attachments"]) }
    ));
});

describe("a steer shows until it lands", () => {
  const landed = (sequence: number, text: string) =>
    event(
      sequence,
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId,
        turnId: TurnId.make("t-1"),
        item: TurnItem.cases.UserMessage.make({ id: `u-${sequence}`, text, startedAt: at }),
        subagentId: null,
      })
    );

  const steering = (thread: ThreadController) =>
    thread.get().steers.map((entry) => `${entry.status}: ${entry.text}`);

  test("in the thread at once, then gone once the Harness takes it in", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        host.holdDispatches();
        thread.type("use the env var");
        const taken = thread.submit();
        yield* until(thread, (s) => s.steers.length > 0);
        expect(steering(thread)).toEqual(["sending: use the env var"]);
        expect(thread.get().text).toBe("");

        yield* host.releaseDispatches();
        yield* Effect.promise(() => taken);
        expect(steering(thread)).toEqual(["sent: use the env var"]);
        expect(thread.busy()).toBe(true);

        yield* host.push(landed(2, "use the env var"));
        yield* until(thread, (s) => s.steers.length === 0);
      })
    ));

  test("fails when the Turn ends first, and goes back to the composer to send again", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("also run lint");
        yield* Effect.promise(() => thread.submit());

        yield* host.push(ended(2, turn(1)));
        const failed = yield* until(thread, (s) => s.steers[0]?.status === "failed");
        expect(failed.steers[0]?.error).toBe("The turn ended before it landed");

        thread.editSteer(failed.steers[0]?.id ?? "");
        expect(thread.get().steers).toEqual([]);
        expect(thread.get().text).toBe("also run lint");
      })
    ));
});

describe("scrolling back", () => {
  const history = Array.from({ length: 5 }, (_, index) => turn(index));
  const indexes = (state: ThreadState) => state.fold?.turns.map((entry) => entry.turn.index);

  test("pages in the Turns before the feed's, keeps them through a fresh Snapshot, then stops", () =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(snapshot([{ turn: turn(3) }, { turn: turn(4) }]));
          yield* until(thread, (s) => s.fold !== null);

          thread.loadOlder();
          const paged = yield* until(thread, (s) => s.older === "all");
          expect(indexes(paged)).toEqual([0, 1, 2, 3, 4]);

          // A reconnect's Snapshot holds only the recent Turns again.
          yield* host.push(
            snapshot([{ turn: turn(3) }, { turn: turn(4) }], { title: "After the reconnect" })
          );
          yield* until(thread, (s) => s.fold?.session.title === "After the reconnect");
          expect(indexes(thread.get())).toEqual([0, 1, 2, 3, 4]);

          // Asking for more would read "loading" at once.
          thread.loadOlder();
          expect(thread.get().older).toBe("all");
          expect(host.pagesAsked).toEqual([3]);
        }),
      { history }
    ));

  test("a Host that can't page to a phone shows what the feed holds, and never asks", () =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(snapshot([{ turn: turn(3) }, { turn: turn(4) }]));
          yield* until(thread, (s) => s.fold !== null);

          thread.loadOlder();
          yield* until(thread, (s) => s.older === "all");
          expect(indexes(thread.get())).toEqual([3, 4]);
          expect(host.pagesAsked).toEqual([]);
        }),
      { history, capabilities: new Set(["session.steer"]) }
    ));
});

describe("the Critical finding", () => {
  const head = "c0ffee";
  const ref = "refs/polaris/checkpoints/s-1/t-1/after";

  test("comes from the summary cached at the last ended Turn's checkpoint", () =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(snapshot([{ turn: working }], { state: "working" }));
          yield* until(thread, (s) => s.fold !== null);
          yield* host.push(checkpoint(2, 1, ref, head));
          yield* host.push(ended(3, turn(1, { checkpointAfter: ref })));
          const state = yield* until(thread, (s) => s.findings.length > 0);
          expect(state.findings.map((f) => f.title)).toEqual(["Secret-like value committed"]);
          expect(host.summariesAsked).toContain(head);
        }),
      { summaries: new Map([[head, summaryAt(head, [finding()])]]) }
    ));

  test("a Snapshot's Turn names its commit, with no checkpoint on this feed", () =>
    withThread(
      (host, thread) =>
        Effect.gen(function* () {
          yield* host.push(
            snapshot([{ turn: turn(1, { checkpointAfter: ref, checkpointAfterCommit: head }) }])
          );
          const state = yield* until(thread, (s) => s.findings.length > 0);
          expect(state.findings.map((f) => f.title)).toEqual(["Secret-like value committed"]);
        }),
      { summaries: new Map([[head, summaryAt(head, [finding()])]]) }
    ));

  test("is absent when no summary is cached, until a Turn has one", () => {
    const later = "beaded";
    const laterRef = "refs/polaris/checkpoints/s-1/t-2/after";

    return withThread(
      (host, thread) =>
        Effect.gen(function* () {
          let before = 0;
          thread.subscribe(() => {
            if (!host.summariesAsked.includes(later)) before += thread.get().findings.length;
          });
          yield* host.push(snapshot([{ turn: working }], { state: "working" }));
          yield* until(thread, (s) => s.fold !== null);
          yield* host.push(checkpoint(2, 1, ref, head));
          yield* host.push(ended(3, turn(1, { checkpointAfter: ref })));
          yield* until(thread, () => host.summariesAsked.includes(head));

          yield* host.push(started(4, turn(2, { status: "working", endedAt: null })));
          yield* host.push(checkpoint(5, 2, laterRef, later));
          yield* host.push(ended(6, turn(2, { checkpointAfter: laterRef })));
          yield* until(thread, (s) => s.findings.length > 0);
          expect(before).toBe(0);
        }),
      { summaries: new Map([[later, summaryAt(later, [finding()])]]) }
    );
  });
});

describe("pending requests", () => {
  const long = Array.from({ length: 8 }, (_, i) => `step ${i} && echo ${"x".repeat(60)}`).join(
    "\n"
  );

  test("a long command Home can't approve inline is answered in the thread, once", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const asked = request({ detail: long });
        yield* host.push(snapshot([{ turn: working }], { state: "needs-you" }, [asked]));
        const state = yield* until(thread, (s) => s.fold !== null);
        expect(state.fold?.pendingApprovals.map((r) => r.detail)).toEqual([long]);

        host.holdDispatches();
        const first = thread.respond(asked, allow);
        const second = thread.respond(asked, allow);
        expect(thread.get().answering).toEqual([requestKey(asked)]);
        yield* host.releaseDispatches();
        yield* Effect.promise(() => Promise.all([first, second]));

        const sent = host.commands.filter((c) => Predicate.isTagged(c, "RespondToApproval"));
        expect(sent.length).toBe(1);
        expect(Predicate.isTagged(sent[0], "RespondToApproval") && sent[0].requestId).toBe(
          asked.id
        );
        expect(thread.get().answering).toEqual([]);
      })
    ));
});

describe("a Polaris Subagent's request in its parent's thread", () => {
  const child = SessionId.make("s-child");

  const asking = (host: FakeHost, thread: ThreadController, ...pending: ApprovalRequest[]) =>
    Effect.gen(function* () {
      yield* host.push(snapshot([{ turn: working }], { state: "needs-you" }, pending));
      yield* until(thread, (s) => s.fold !== null);
    });

  const answeredTo = (host: FakeHost) =>
    host.commands.flatMap((c) =>
      Predicate.isTagged(c, "RespondToApproval") ? [[c.sessionId, c.requestId]] : []
    );

  test("an approval goes to the Subagent that asked, not the parent", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const asked = request({ sessionId: child });
        yield* asking(host, thread, asked);
        yield* Effect.promise(() => thread.respond(asked, allow));

        expect(answeredTo(host)).toEqual([[child, asked.id]]);
      })
    ));

  test("answering colliding requests in one thread sends one decision to each owner", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const parentRequest = request();
        const childRequest = request({ sessionId: child });
        yield* host.push(
          snapshot([{ turn: working }], { state: "needs-you" }, [parentRequest, childRequest])
        );
        yield* until(thread, (s) => s.fold !== null);

        host.holdDispatches();
        const first = thread.respond(parentRequest, allow);
        const second = thread.respond(childRequest, allow);
        expect(thread.get().answering).toEqual([
          requestKey(parentRequest),
          requestKey(childRequest),
        ]);
        yield* host.releaseDispatches();
        yield* Effect.promise(() => Promise.all([first, second]));

        expect(answeredTo(host)).toHaveLength(2);
        expect(answeredTo(host)).toContainEqual([parentRequest.sessionId, parentRequest.id]);
        expect(answeredTo(host)).toContainEqual([childRequest.sessionId, childRequest.id]);
      })
    ));

  test("a typed answer from the composer goes to the Subagent that asked", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const asked = request({ sessionId: child, kind: "question", title: "Which base?" });
        yield* asking(host, thread, asked);
        thread.type("main");
        yield* Effect.promise(() => thread.submit());

        expect(answeredTo(host)).toEqual([[child, asked.id]]);
      })
    ));

  test("a secret goes to the Subagent that asked even if its parent used the same id", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const asked = request({ sessionId: child, kind: "secret", title: "API key" });
        yield* asking(host, thread, request({ kind: "secret" }), asked);
        yield* Effect.promise(() => thread.provideSecret(asked, "tskey-auth-k1"));

        expect(host.secrets).toEqual([
          { sessionId: child, requestId: asked.id, value: "tskey-auth-k1" },
        ]);
      })
    ));
});

describe("a Secret Request", () => {
  const secret = request({ kind: "secret", title: "Tailscale auth key", detail: "To join" });

  const asking = (host: FakeHost, thread: ThreadController) =>
    Effect.gen(function* () {
      yield* host.push(snapshot([{ turn: working }], { state: "needs-you" }, [secret]));
      yield* until(thread, (s) => s.fold !== null);
    });

  test("goes trimmed by secret.provide, never as a command, and leaves nothing in state", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* asking(host, thread);
        yield* Effect.promise(() => thread.provideSecret(secret, "  tskey-auth-k1  \n"));

        expect(host.secrets).toEqual([{ sessionId, requestId: secret.id, value: "tskey-auth-k1" }]);
        expect(host.commands).toEqual([]);
        expect(JSON.stringify(thread.get())).not.toContain("tskey-auth-k1");
      })
    ));

  test("a refusal shows the Host's own words on the card", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* asking(host, thread);
        host.rejectNextSecret("ended", "This request already ended");
        yield* Effect.promise(() => thread.provideSecret(secret, "tskey-auth-k1"));

        expect(thread.get().requestErrors.get(requestKey(secret))).toBe(
          "This request already ended"
        );
        expect(thread.get().answering).toEqual([]);
      })
    ));

  test("a value the Host would refuse is never sent, and says why", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* asking(host, thread);
        yield* Effect.promise(() => thread.provideSecret(secret, "line one\nline two"));

        expect(host.secrets).toEqual([]);
        expect(thread.get().requestErrors.get(requestKey(secret))).toBe("Use a single line");
      })
    ));
});

describe("one submission, one command", () => {
  test("text typed after Send survives the send's acknowledgement and is saved", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* untilContinuity(host, thread);
        thread.type("message A");
        host.holdDispatches();
        const sending = thread.submit();
        yield* until(thread, (s) => s.sends[0]?.status === "sending");
        thread.type("draft B");
        yield* host.releaseDispatches();
        yield* Effect.promise(() => sending);
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        yield* until(thread, () => host.saved.at(-1) === "draft B");

        expect(host.commands.length).toBe(1);
        expect(thread.get().text).toBe("draft B");
      })
    ));

  test("Return and the Send button before the Host answers make one Turn", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("run the tests");
        host.holdDispatches();
        const keyboard = thread.submit();
        const button = thread.submit();
        yield* host.releaseDispatches();
        yield* Effect.promise(() => Promise.all([keyboard, button]));
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        expect(thread.get().queued).toEqual([]);
        expect(host.commands.map((c) => c._tag)).toEqual(["SendTurn"]);
      })
    ));

  test("a retry after a lost answer reuses the command id; a new message gets its own", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("run the tests");
        host.dropNextAnswer();
        yield* Effect.promise(() => thread.submit());
        const [lost] = (yield* until(thread, (s) => s.sends[0]?.status === "failed")).sends;
        expect(lost?.error).toBe(droppedSend("attic-rpi"));

        thread.sendAgain(lost!.id);
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        yield* host.push(started(2, turn(1, { status: "working", endedAt: null })));
        yield* until(thread, (s) => s.sends.length === 0);
        yield* host.push(ended(3, turn(1)));
        yield* host.push(stateChanged(4, "idle"));
        yield* until(thread, (s) => s.fold?.turns.at(-1)?.turn.status === "completed");
        thread.type("then lint");
        yield* Effect.promise(() => thread.submit());
        yield* until(thread, (s) => s.sends.length === 1 && s.sends[0]?.status === "sent");
        const [first, retry, next] = host.commandIds;
        expect(retry).toBe(first);
        expect(next).not.toBe(first);
      })
    ));
});

describe("a send while the host is away (MX-AV)", () => {
  test("shows queued, goes once the host is back, and leaves when its turn starts", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        host.goAway();
        thread.hostLive(false);
        thread.type("rerun the flaky test");
        expect(yield* Effect.promise(() => thread.submit())).toBe(true);
        yield* until(thread, () => host.parked() > 0);

        expect(thread.get().text).toBe("");
        expect(thread.get().sends.map((entry) => [entry.text, entry.status])).toEqual([
          ["rerun the flaky test", "queued"],
        ]);
        expect(host.commands).toEqual([]);

        yield* host.comeBack();
        thread.hostLive(true);
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        expect(host.commands.map((c) => Predicate.isTagged(c, "SendTurn") && c.prompt)).toEqual([
          "rerun the flaky test",
        ]);

        yield* host.push(started(2, turn(1, { status: "working", endedAt: null })));
        yield* until(thread, (s) => s.sends.length === 0);
      })
    ));

  test("a second message while one is queued waits for its turn, then goes as the next", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        host.goAway();
        thread.hostLive(false);
        thread.type("first");
        yield* Effect.promise(() => thread.submit());
        thread.type("second");
        yield* Effect.promise(() => thread.submit());
        expect(thread.get().queued.map((held) => held.text)).toEqual(["second"]);

        yield* host.comeBack();
        thread.hostLive(true);
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        // An unrelated change on the feed before the first Turn starts sends nothing more.
        yield* host.push(stateChanged(2, "idle"));
        yield* until(thread, (s) => s.fold?.sequence === 2);
        expect(thread.get().queued.map((held) => held.text)).toEqual(["second"]);
        expect(host.commands.length).toBe(1);

        yield* host.push(started(3, turn(1, { status: "working", endedAt: null })));
        yield* host.push(ended(4, turn(1)));
        yield* host.push(stateChanged(5, "idle"));
        yield* until(thread, () => host.commands.length === 2 && !thread.busy());
        expect(host.commands.map((c) => Predicate.isTagged(c, "SendTurn") && c.prompt)).toEqual([
          "first",
          "second",
        ]);
      })
    ));

  test("keeps its thread open after the screen lets go, until it is sent", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeFakeHost();
          const registry = makeThreadRegistry();
          const source = daemonThreadSource({ live: host.live, capabilities: ALL });
          const lease = registry.acquire("h/s-1", () => openThread(source, sessionId));
          const thread = lease!.controller;
          yield* host.push(snapshot([{ turn: turn(0) }]));
          yield* until(thread, (s) => s.fold !== null);
          host.goAway();
          thread.hostLive(false);
          thread.type("sent from the train");
          yield* Effect.promise(() => thread.submit());
          lease!.release();

          expect(registry.acquire("h/s-1", null)?.controller).toBe(thread);
          yield* host.comeBack();
          yield* until(thread, (s) => s.sends[0]?.status === "sent");
          expect(host.commands.length).toBe(1);
        })
      )
    ));
});

describe("a failed send (MX-AV)", () => {
  test("stays in the thread with the host's reason, and Send again sends it", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        host.refuseNext("the session is archived");
        thread.type("try again");
        yield* Effect.promise(() => thread.submit());
        const [failed] = (yield* until(thread, (s) => s.sends[0]?.status === "failed")).sends;
        expect(failed?.error).toBe("the session is archived");
        expect(thread.get().text).toBe("");
        expect(thread.busy()).toBe(false);

        thread.sendAgain(failed!.id);
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        expect(host.commands.length).toBe(1);
      })
    ));
});

test("after a reconnect the thread counts as caught up only once its feed says so there", () =>
  withThread((host, thread) =>
    Effect.gen(function* () {
      const caughtUp = (sequence: number) =>
        SessionStreamItem.cases.Synchronized.make({ sequence: Sequence.make(sequence) });

      yield* host.push(snapshot([{ turn: turn(0) }]));
      yield* host.push(caughtUp(1));
      yield* until(thread, (s) => s.syncedEpoch === 1);

      host.goAway();
      yield* host.dropFeed();
      yield* host.comeBack();
      // The new connection replays what changed first: what the thread shows may still be stale.
      yield* host.push(stateChanged(2, "working"));
      yield* until(thread, (s) => s.fold?.session.state === "working");
      expect(thread.get().syncedEpoch).toBe(1);

      yield* host.push(caughtUp(2));
      yield* until(thread, (s) => s.syncedEpoch === 2);
    })
  ));
