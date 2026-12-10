import { expect, test } from "bun:test";
import { CommandId } from "@polaris/protocol";
import { CommandRejected, type HostView, HostUnreachable, type PolarisClient } from "@polaris/sdk";
import { fakeGlasses } from "../glasses/fake.testing.ts";
import { entry, host, session } from "../model/fixtures.testing.ts";
import { startApp } from "./controller.ts";

// Only the Client boundary is faked; the controller, model, renderer and microphone run normally.
const client = (views: ReadonlyArray<HostView>, close: () => Promise<void>): PolarisClient => {
  return {
    hosts: [],
    connect: async () => {
      throw new Error("unexpected connect");
    },
    subscribeHost: async function* () {
      yield* views;
    },
    sendTurn: async () => {
      throw new Error("unexpected send");
    },
    respondToApproval: async () => {
      throw new Error("unexpected approval");
    },
    interrupt: async () => {
      throw new Error("unexpected interrupt");
    },
    continue: async () => {
      throw new Error("unexpected continue");
    },
    startSession: async () => {
      throw new Error("unexpected start");
    },
    close,
    subscribeHosts: async function* () {
      yield views;
    },
    subscribeSession: async function* () {},
    transcribe: async function* (_host: string, audio: AsyncIterable<Uint8Array>) {
      for await (const _frame of audio)
        yield { finalText: "", interimText: "hello", finished: false };
    },
  };
};

const views = [host("h", [entry(session("s", "idle"))])];

const tick = () => Bun.sleep(10);

test("a reconnect waiting for close cannot install a second client after a newer reconnect", async () => {
  const closing = Promise.withResolvers<void>();
  const glasses = fakeGlasses();
  const opened: Array<ReadonlyArray<string>> = [];

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async (pairings) => {
      opened.push(pairings);

      return client(views, opened.length === 1 ? () => closing.promise : async () => {});
    },
  });

  await app.pair(["first"]);
  const old = app.reconnect();
  await app.pair(["replacement"]);
  closing.resolve();
  await old;
  expect(opened).toEqual([["first"], ["replacement"]]);
  await app.close();
});

test("closing while connect is pending disposes it, and later reconnects cannot reopen", async () => {
  const pending = Promise.withResolvers<PolarisClient>();
  let opens = 0;
  let closes = 0;

  const app = startApp({
    glasses: fakeGlasses(),
    renderDelayMs: 0,
    connect: () => {
      opens++;

      return pending.promise;
    },
  });

  const pairing = app.pair(["first"]);
  await tick();
  await app.close();
  pending.resolve(
    client(views, async () => {
      closes++;
    })
  );
  await pairing;
  await app.reconnect();
  await app.pair(["second"]);
  expect(opens).toBe(1);
  expect(closes).toBe(1);
});

test.each(["double-click", "exited", "reconnect"] as const)(
  "%s stops an active microphone",
  async (action) => {
    const glasses = fakeGlasses();

    const app = startApp({
      glasses,
      renderDelayMs: 0,
      connect: async () => client(views, async () => {}),
    });

    await app.pair(["paired"]);
    await tick();
    glasses.send({ kind: "click", index: 0 });
    await app.settled();
    glasses.send({ kind: "long-press" });
    await tick();
    expect(glasses.microphoneOn()).toBe(true);

    if (action === "reconnect") await app.reconnect();
    else glasses.send({ kind: action });
    await tick();
    expect(glasses.microphoneOn()).toBe(false);

    if (action === "reconnect")
      expect(app.state().screen).toMatchObject({ kind: "voice", voice: { phase: "failed" } });
    await app.close();
  }
);

test("a tap cannot send a finished transcript until Send is actually on the glasses", async () => {
  const glasses = fakeGlasses();
  const sent: Array<string> = [];

  const app = startApp({
    glasses,
    renderDelayMs: 50,
    connect: async () => ({
      ...client(views, async () => {}),
      transcribe: async function* () {
        yield { finalText: "run the tests", interimText: "", finished: true };
      },
      sendTurn: async (_host, _session, text) => {
        sent.push(text);
      },
    }),
  });

  await app.pair(["paired"]);
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await app.settled();
  glasses.send({ kind: "long-press" });
  await tick();
  expect(app.state().screen).toMatchObject({ kind: "voice", voice: { phase: "review" } });
  expect(glasses.rows()).toEqual([]);
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(sent).toEqual([]);
  await app.settled();
  expect(glasses.rows()).toEqual(["Send", "Retry", "Cancel"]);
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(sent).toEqual(["run the tests"]);
  await app.close();
});

test("a reconnect on the review screen keeps the transcript, and Send uses the new client", async () => {
  const glasses = fakeGlasses();
  const sent: Array<string> = [];
  let clients = 0;

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => {
      const mine = ++clients;

      return {
        ...client(views, async () => {}),
        transcribe: async function* () {
          yield { finalText: "run the tests", interimText: "", finished: true };
        },
        sendTurn: async (_host, _session, text) => {
          sent.push(`${mine}:${text}`);
        },
      };
    },
  });

  await app.pair(["paired"]);
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await app.settled();
  glasses.send({ kind: "long-press" });
  await tick();
  expect(app.state().screen).toMatchObject({ kind: "voice", voice: { phase: "review" } });
  await app.reconnect();
  await tick();
  expect(app.state().screen).toMatchObject({
    kind: "voice",
    voice: { phase: "review", finalText: "run the tests" },
  });
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(sent).toEqual(["2:run the tests"]);
  await app.close();
});

test("Send while a reconnect has no client keeps the transcript, and Send after it delivers", async () => {
  const glasses = fakeGlasses();
  const sent: Array<string> = [];
  let clients = 0;

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => {
      const mine = ++clients;

      return {
        ...client(views, async () => {}),
        transcribe: async function* () {
          yield { finalText: "run the tests", interimText: "", finished: true };
        },
        sendTurn: async (_host, _session, text) => {
          sent.push(`${mine}:${text}`);
        },
      };
    },
  });

  await app.pair(["paired"]);
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await app.settled();
  glasses.send({ kind: "long-press" });
  await tick();
  await app.settled();
  const reconnecting = app.reconnect();
  glasses.send({ kind: "click", index: 0 });
  await reconnecting;
  await tick();
  expect(sent).toEqual([]);
  expect(app.state()).toMatchObject({
    screen: { kind: "voice", voice: { phase: "review", finalText: "run the tests" } },
    notice: "Reconnecting. Send again in a moment.",
  });
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(sent).toEqual(["2:run the tests"]);
  await app.close();
});

test("a failed Send returns to its review with the reason, so it can be sent again", async () => {
  const glasses = fakeGlasses();
  const sent: Array<string> = [];
  let fail = true;

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => ({
      ...client(views, async () => {}),
      transcribe: async function* () {
        yield { finalText: "run the tests", interimText: "", finished: true };
      },
      sendTurn: async (_host, _session, text) => {
        if (fail) throw new Error("socket closed");
        sent.push(text);
      },
    }),
  });

  await app.pair(["paired"]);
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await app.settled();
  glasses.send({ kind: "long-press" });
  await tick();
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(app.state().screen).toMatchObject({
    kind: "voice",
    voice: { phase: "review", finalText: "run the tests" },
  });
  expect(app.state().notice).not.toBeNull();
  fail = false;
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(sent).toEqual(["run the tests"]);
  expect(app.state()).toMatchObject({ screen: { kind: "session" }, notice: "Sent" });
  await app.close();
});

/** A Host that applies each commandId once, as the Daemon does; no id is a fresh command. */
const dedupingHost = () => {
  const applied = new Map<string, string>();
  const turns: Array<string> = [];

  const apply = (text: string, commandId: string | undefined) => {
    if (commandId !== undefined && applied.has(commandId)) return;

    if (commandId !== undefined) applied.set(commandId, text);
    turns.push(text);
  };

  return { apply, turns };
};

const reviewTranscript = async (
  app: ReturnType<typeof startApp>,
  glasses: ReturnType<typeof fakeGlasses>
) => {
  await app.pair(["paired"]);
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await app.settled();
  glasses.send({ kind: "long-press" });
  await tick();
  await app.settled();
};

test("a Send whose reply is lost after the Host commits it is resent with its id, not sent twice", async () => {
  const glasses = fakeGlasses();
  const hostSide = dedupingHost();
  let loseReply = true;

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => ({
      ...client(views, async () => {}),
      transcribe: async function* () {
        yield { finalText: "run the tests", interimText: "", finished: true };
      },
      sendTurn: async (_host, _session, text, options) => {
        hostSide.apply(text, options?.commandId);

        if (loseReply) throw new HostUnreachable({ hostId: "h", detail: "socket closed" });
      },
    }),
  });

  await reviewTranscript(app, glasses);
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(app.state().screen).toMatchObject({ kind: "voice", voice: { phase: "review" } });
  loseReply = false;
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(hostSide.turns).toEqual(["run the tests"]);
  expect(app.state()).toMatchObject({ screen: { kind: "session" }, notice: "Sent" });
  await app.close();
});

test("a Send the Host refused is resent as a new command, so the refusal isn't replayed", async () => {
  const glasses = fakeGlasses();
  const ids: Array<string | undefined> = [];
  let refuse = true;

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => ({
      ...client(views, async () => {}),
      transcribe: async function* () {
        yield { finalText: "run the tests", interimText: "", finished: true };
      },
      sendTurn: async (_host, _session, _text, options) => {
        ids.push(options?.commandId);

        if (refuse)
          throw new CommandRejected({
            commandId: CommandId.make(options?.commandId ?? "none"),
            reason: "The session is busy",
          });
      },
    }),
  });

  await reviewTranscript(app, glasses);
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(app.state().notice).toBe("The session is busy");
  refuse = false;
  await app.settled();
  glasses.send({ kind: "click", index: 0 });
  await tick();
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
  await app.close();
});

/** Glasses and an app whose Sends wait on `replies`, against a Host that dedupes commandIds. */
const deferredSends = () => {
  const glasses = fakeGlasses();
  const hostSide = dedupingHost();
  const replies: Array<PromiseWithResolvers<void>> = [];

  const app = startApp({
    glasses,
    renderDelayMs: 0,
    connect: async () => ({
      ...client(views, async () => {}),
      transcribe: async function* () {
        yield { finalText: "run the tests", interimText: "", finished: true };
      },
      sendTurn: (_host, _session, text, options) => {
        hostSide.apply(text, options?.commandId);
        const reply = Promise.withResolvers<void>();
        replies.push(reply);

        return reply.promise;
      },
    }),
  });

  const lose = async (index: number) => {
    replies[index]?.reject(new HostUnreachable({ hostId: "h", detail: "socket closed" }));
    await tick();
  };

  const record = async () => {
    glasses.send({ kind: "long-press" });
    await tick();
    await app.settled();
  };

  const send = async () => {
    glasses.send({ kind: "click", index: 0 });
    await tick();
  };

  return { app, glasses, hostSide, lose, record, send };
};

test("the same words recorded again after leaving a failed Send's review are a new Turn", async () => {
  const { app, glasses, hostSide, lose, record, send } = deferredSends();

  await reviewTranscript(app, glasses);
  await send();
  await lose(0);
  glasses.send({ kind: "double-click" });
  await app.settled();
  await record();
  await send();
  expect(hostSide.turns).toEqual(["run the tests", "run the tests"]);
  await app.close();
});

test("a Send that fails while a newer review is on screen doesn't lend that review its id", async () => {
  const { app, glasses, hostSide, lose, record, send } = deferredSends();

  await reviewTranscript(app, glasses);
  await send();
  await record();
  await lose(0);
  expect(app.state().screen).toMatchObject({ kind: "voice", voice: { phase: "review" } });
  await app.settled();
  await send();
  expect(hostSide.turns).toEqual(["run the tests", "run the tests"]);
  await app.close();
});
