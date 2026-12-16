import { describe, expect, test } from "bun:test";
import { Attachment, AttachmentId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { attachAccess, attachmentsOf, attachmentStore } from "../composer/attach.ts";
import {
  cantStop,
  lostAnswer,
  type ThreadController,
  type ThreadState,
  openThread,
} from "./controller.ts";
import {
  ended,
  type FakeHost,
  makeFakeHost,
  request,
  sessionId,
  snapshot,
  started,
  turn,
} from "./daemon.testing.ts";
import { daemonThreadSource } from "./source.ts";

/** Waits for the controller's state to satisfy `ok`, or fails naming what it last held. */
const until = (thread: ThreadController, ok: (state: ThreadState) => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 400; i++) {
      if (ok(thread.get())) return thread.get();
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }

    return yield* Effect.die(new Error(`never reached; held ${JSON.stringify(thread.get())}`));
  });

const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 40)));

/** A thread on a fake Host that can drop and come back (MX-AV). */
const withThread = (run: (host: FakeHost, thread: ThreadController) => Effect.Effect<void>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* makeFakeHost();

        const capabilities = new Set([
          "session.steer",
          "session.steer-attachments",
          "session.continuity",
        ]);

        const source = daemonThreadSource({ live: host.live, capabilities });
        const thread = openThread(source, sessionId, { draftDelayMs: 10, hostName: "lucas-rpi" });

        yield* Effect.ensuring(
          run(host, thread),
          Effect.sync(() => thread.dispose())
        );
      })
    )
  );

const working = turn(1, { status: "working", endedAt: null });

describe("staged files while the host is away (MX-AV)", () => {
  const report = new Attachment({
    id: AttachmentId.make("att-report"),
    name: "report.txt",
    mimeType: "text/plain",
    size: 94,
    hostPath: "/staging/att-report/report.txt",
    width: null,
    height: null,
  });

  test("a steer before the away effect fails with its files and only a manual retry reaches the Host", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }], { state: "working" }));
        yield* until(thread, (s) => s.fold !== null);
        thread.type("Check the report");
        host.goAway();
        const sending = thread.submit([report], true);
        thread.hostLive(false);
        yield* settle;
        const failed = thread.get().steers[0];

        yield* host.comeBack();
        thread.hostLive(true);
        yield* Effect.promise(() => sending);
        expect(host.commands).toEqual([]);
        expect(failed).toMatchObject({ status: "failed", error: lostAnswer("lucas-rpi") });

        const files = thread.editSteer(failed?.id ?? "");
        yield* Effect.promise(() => thread.submit(files, true));
        const [retried] = host.commands;
        expect(Predicate.isTagged(retried, "Steer") && retried).toMatchObject({
          text: "Check the report",
          attachments: [report.id],
        });
      })
    ));

  test("a text answer can't consume an unsent file, even across reconnect", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        const question = request({ kind: "question", title: "Where are the results?" });
        yield* host.push(snapshot([{ turn: working }], { state: "needs-you" }, [question]));
        yield* until(thread, (s) => s.fold !== null);
        const store = attachmentStore(() => Promise.resolve(report));
        store.restore([report]);
        host.goAway();
        thread.hostLive(false);
        thread.type("See the report");
        const away = attachmentsOf(store, store.chips(), attachAccess(null, true), () => undefined);
        const sent = away.submission();
        const sending = thread.submit(sent.attachments);

        yield* host.comeBack();
        thread.hostLive(true);

        if (yield* Effect.promise(() => sending)) sent.done();

        expect(store.submission().ids).toEqual([report.id]);
        expect(thread.get().text).toBe("See the report");
        expect(host.commands).toEqual([]);

        store.clear();
        expect(yield* Effect.promise(() => thread.submit(store.submission().attachments))).toBe(
          true
        );
        expect(host.commands).toMatchObject([
          { requestId: question.id, decision: { text: "See the report" } },
        ]);
      })
    ));

  test("stay with the text they were staged for; only a new pick waits for the host", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: turn(0) }]));
        yield* until(thread, (s) => s.fold !== null);
        const store = attachmentStore(() => Promise.resolve(report));
        store.add([
          {
            uri: "file:///r",
            name: "report.txt",
            mimeType: "text/plain",
            size: 94,
            isImage: false,
          },
        ]);
        yield* settle;
        const connected = attachAccess(["attachments.stage"], false);

        host.goAway();
        thread.hostLive(false);

        const away = attachmentsOf(
          store,
          store.chips(),
          attachAccess(null, connected.able),
          () => undefined
        );

        expect(away.input?.chips.map((chip) => chip.name)).toEqual(["report.txt"]);
        expect(away.input?.pick).toBeNull();

        thread.type("summarise the attached report");
        const sent = away.submission();
        expect(yield* Effect.promise(() => thread.submit(sent.attachments))).toBe(true);

        yield* host.comeBack();
        thread.hostLive(true);
        yield* until(thread, (s) => s.sends[0]?.status === "sent");
        const [turnSent] = host.commands;
        expect(Predicate.isTagged(turnSent, "SendTurn") && turnSent.attachments).toEqual([
          report.id,
        ]);
      })
    ));
});

describe("Stop while the host is away (MX-AV)", () => {
  test.each(["before", "after"])("a press %s the away effect never stops a later Turn", (timing) =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }]));
        yield* until(thread, (s) => s.fold !== null);
        host.goAway();

        if (timing === "after") thread.hostLive(false);
        const stopping = thread.interrupt();

        if (timing === "before") thread.hostLive(false);
        yield* settle;
        const errorWhileAway = thread.get().error;

        yield* host.push(ended(2, turn(1)));
        yield* host.push(started(3, turn(2, { status: "working", endedAt: null })));
        yield* host.comeBack();
        thread.hostLive(true);
        yield* Effect.promise(() => stopping);
        expect(host.commands.filter((c) => Predicate.isTagged(c, "Interrupt"))).toEqual([]);
        expect(errorWhileAway).toBe(cantStop("lucas-rpi"));

        yield* Effect.promise(() => thread.interrupt());
        expect(host.commands.filter((c) => Predicate.isTagged(c, "Interrupt")).length).toBe(1);
      })
    )
  );
});
