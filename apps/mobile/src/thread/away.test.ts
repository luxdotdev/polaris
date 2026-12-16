import { describe, expect, test } from "bun:test";
import { Attachment, AttachmentId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { attachAccess, attachmentsOf, attachmentStore } from "../composer/attach.ts";
import { cantStop, type ThreadController, type ThreadState, openThread } from "./controller.ts";
import {
  ended,
  type FakeHost,
  makeFakeHost,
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
        const capabilities = new Set(["session.steer", "session.continuity"]);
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
  test("never reaches the Host after it is back, where it could stop a later Turn", () =>
    withThread((host, thread) =>
      Effect.gen(function* () {
        yield* host.push(snapshot([{ turn: working }]));
        yield* until(thread, (s) => s.fold !== null);
        host.goAway();
        thread.hostLive(false);
        void thread.interrupt();
        yield* settle;

        yield* host.comeBack();
        thread.hostLive(true);
        yield* host.push(ended(2, turn(1)));
        yield* host.push(started(3, turn(2, { status: "working", endedAt: null })));
        yield* settle;
        expect(host.commands.filter((c) => Predicate.isTagged(c, "Interrupt"))).toEqual([]);
        expect(thread.get().error).toBe(cantStop("lucas-rpi"));

        yield* Effect.promise(() => thread.interrupt());
        expect(host.commands.filter((c) => Predicate.isTagged(c, "Interrupt")).length).toBe(1);
      })
    ));
});
