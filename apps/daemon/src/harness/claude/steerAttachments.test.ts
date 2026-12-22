/** A steer with attachments on Claude Code (ENG-662): images inline in the injected message. */
import { expect, test } from "bun:test";
import { Attachment, AttachmentId, SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Exit, Scope } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { assistant, collectEvents, FakeClaude, result } from "./fakeClaude.ts";

const T1 = TurnId.make("turn-1");

const png = new Attachment({
  id: AttachmentId.make("a1"),
  name: "shot.png",
  mimeType: "image/png",
  size: 4,
  hostPath: "/stage/shot.png",
  width: 2,
  height: 2,
});

const open = async () => {
  const fake = new FakeClaude();
  const scope = Effect.runSync(Scope.make());

  const session = await Effect.runPromise(
    makeClaudeDriver({
      query: fake.query,
      claudePath: () => "/opt/bin/claude",
      stagingDir: "/stage",
      readFile: async () => new Uint8Array([137, 80, 78, 71]),
    })
      .open({
        sessionId: SessionId.make("s1"),
        cwd: "/work/repo",
        permissionMode: "full-access",
        model: null,
        effort: null,
        resumeCursor: null,
      })
      .pipe(Scope.provide(scope))
  );

  const collector = collectEvents(session.events);
  await Effect.runPromise(
    session.sendTurn({ turnId: T1, prompt: "fix it", attachments: [], model: null, effort: null })
  );
  await fake.nextInput(0);

  return {
    fake,
    session,
    events: collector.events,
    waitFor: collector.waitFor,
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await collector.join();
    },
  };
};

const landed = (events: ReadonlyArray<HarnessEvent>) =>
  events.flatMap((e) =>
    HarnessEvent.$is("ItemCompleted")(e) && TurnItem.guards.UserMessage(e.item) ? [e.item] : []
  );

test("a steer's image goes inline with its text, and lands in the Turn with the attachment", async () => {
  const { fake, session, events, waitFor, close } = await open();

  try {
    await Effect.runPromise(session.steer("like this", [png]));
    const sent = await fake.nextInput(1);

    expect(sent.message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw==" } },
      { type: "text", text: "like this" },
    ]);

    fake.emit({ ...sent, session_id: "claude-session-1", isReplay: true as const });
    fake.emit(assistant("m1", [{ type: "text", text: "Got it." }]));
    await waitFor(() => landed(events).length === 1, "landed steer");

    expect(landed(events)).toMatchObject([
      { id: `steer:${sent.uuid}`, text: "like this", attachments: [png] },
    ]);
    fake.emit(result([sent.uuid!]));
  } finally {
    await close();
  }
});

test("an image-only steer sends no empty text block", async () => {
  const { fake, session, close } = await open();

  try {
    await Effect.runPromise(session.steer("", [png]));
    const sent = await fake.nextInput(1);

    expect(sent.message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw==" } },
    ]);
  } finally {
    await close();
  }
});
