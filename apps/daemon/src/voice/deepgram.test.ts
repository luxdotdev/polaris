/** The Deepgram client against a local fake of its streaming API. */
import { afterEach, expect, test } from "bun:test";
import { VoiceError } from "@polaris/protocol";
import { Deferred, Effect, Exit, Fiber, Predicate, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { deepgramProvider } from "./deepgram.ts";
import { snapshots } from "./provider.ts";

const KEY = Redacted.make("0123456789abcdef0123456789abcdef01234567");

interface Seen {
  readonly url: URL;
  readonly authorization: string | null;
  readonly audio: Array<number>;
  readonly text: Array<string>;
}

let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  await server?.stop(true);
  server = undefined;
});

const results = (transcript: string, isFinal: boolean) =>
  JSON.stringify({
    type: "Results",
    is_final: isFinal,
    speech_final: isFinal,
    channel: { alternatives: [{ transcript, confidence: 0.9 }] },
  });

/** Answers each audio frame with an interim result and `CloseStream` with a final one. */
const fakeDeepgram = (
  options: {
    readonly status?: number;
    readonly error?: string;
    readonly hang?: boolean;
    readonly closeEarly?: boolean;
    readonly flood?: number;
    readonly closeAfterFlood?: boolean;
  } = {}
) => {
  const seen: Seen = { url: new URL("ws://x"), authorization: null, audio: [], text: [] };
  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) => {
      seen.url.href = request.url;
      Object.assign(seen, { authorization: request.headers.get("authorization") });

      if (options.status !== undefined) return new Response("no", { status: options.status });

      return srv.upgrade(request, { data: undefined })
        ? undefined
        : new Response("upgrade", { status: 400 });
    },
    websocket: {
      open: (ws) => {
        opened.resolve();

        if (options.closeEarly) ws.close(1000);

        for (let i = 0; i < (options.flood ?? 0); i++) ws.send(results("word", true));

        if (options.closeAfterFlood) ws.close(1000);

        if (options.error !== undefined)
          ws.send(JSON.stringify({ type: "Error", description: options.error }));
      },
      close: () => closed.resolve(),
      message: (ws, message) => {
        if (Predicate.isString(message)) {
          seen.text.push(message);

          if (message.includes("CloseStream") && !options.hang) {
            ws.send(results("hello there", true));
            ws.send(JSON.stringify({ type: "Metadata", request_id: "r" }));
            ws.close(1000);
          }

          return;
        }

        seen.audio.push(message.byteLength);
        ws.send(results(`heard ${seen.audio.length}`, false));
      },
    },
  });

  return {
    seen,
    opened: opened.promise,
    closed: closed.promise,
    url: `ws://127.0.0.1:${server.port}/v1/listen`,
  };
};

const pcm = (bytes: number) => new Uint8Array(bytes);

test("streams linear16 with the key in the header, then CloseStream, and folds the results", async () => {
  const { seen, url } = fakeDeepgram();
  const provider = deepgramProvider({ url });

  const exit = await Effect.runPromiseExit(
    Stream.runCollect(snapshots(provider.transcribe(KEY, Stream.make(pcm(3200), pcm(3200)))))
  );

  expect(Exit.isSuccess(exit) ? exit.value.at(-1) : exit).toMatchObject({
    finalText: "hello there",
    finished: true,
  });
  expect(seen.authorization).toBe(`Token ${Redacted.value(KEY)}`);
  expect(Object.fromEntries(seen.url.searchParams)).toMatchObject({
    encoding: "linear16",
    sample_rate: "16000",
    channels: "1",
    interim_results: "true",
  });
  expect(seen.audio).toEqual([3200, 3200]);
  expect(seen.text).toEqual([JSON.stringify({ type: "CloseStream" })]);
});

test("a refused key fails with key-rejected, other refusals with provider-failed", async () => {
  const rejected = fakeDeepgram({ status: 401 });

  const exit = await Effect.runPromiseExit(
    Stream.runCollect(deepgramProvider({ url: rejected.url }).transcribe(KEY, Stream.make(pcm(2))))
  );

  expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain('"reason":"key-rejected"');
  await server?.stop(true);

  const broken = fakeDeepgram({ status: 503 });

  const other = await Effect.runPromiseExit(
    Stream.runCollect(deepgramProvider({ url: broken.url }).transcribe(KEY, Stream.make(pcm(2))))
  );

  expect(other).toEqual(
    Exit.fail(
      new VoiceError({
        reason: "provider-failed",
        message: "Deepgram refused the connection (HTTP 503)",
      })
    )
  );
});

test("a failing audio stream fails the transcription", async () => {
  const { url } = fakeDeepgram();
  const broken = new VoiceError({ reason: "audio-failed", message: "the blob timed out" });

  const exit = await Effect.runPromiseExit(
    Stream.runCollect(
      deepgramProvider({ url }).transcribe(
        KEY,
        Stream.concat(Stream.make(pcm(2)), Stream.fail(broken))
      )
    )
  );

  expect(exit).toEqual(Exit.fail(broken));
});

test("a provider that never finalizes is timed out and its socket closed", async () => {
  const { url, closed } = fakeDeepgram({ hang: true });

  const exit = await Effect.runPromiseExit(
    Stream.runCollect(
      deepgramProvider({ url, finishTimeoutMs: 30 }).transcribe(KEY, Stream.make(pcm(2)))
    )
  );

  expect(exit).toEqual(
    Exit.fail(
      new VoiceError({
        reason: "provider-failed",
        message: "Deepgram did not finish the transcript in time",
      })
    )
  );
  await closed;
});

test("a provider handshake that stalls is timed out and closed", async () => {
  const accepted = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();

  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data: () => accepted.resolve(), close: () => closed.resolve() },
  });

  try {
    const exit = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fiber = yield* Stream.runCollect(
            deepgramProvider({
              url: `ws://127.0.0.1:${listener.port}`,
              connectTimeoutMs: 50,
            }).transcribe(KEY, Stream.never)
          ).pipe(Effect.exit, Effect.forkScoped);

          yield* Effect.promise(() => accepted.promise);
          yield* TestClock.adjust("50 millis");

          return yield* Fiber.join(fiber);
        })
      ).pipe(Effect.provide(TestClock.layer()))
    );

    expect(exit).toEqual(
      Exit.fail(
        new VoiceError({
          reason: "provider-failed",
          message: "Deepgram did not open the connection in time",
        })
      )
    );
    await closed.promise;
  } finally {
    listener.stop(true);
  }
});

test("provider errors never repeat a key from the provider's description", async () => {
  const { url, closed } = fakeDeepgram({ error: `invalid credential ${Redacted.value(KEY)}` });

  const exit = await Effect.runPromiseExit(
    Stream.runCollect(deepgramProvider({ url }).transcribe(KEY, Stream.never))
  );

  expect(exit).toEqual(
    Exit.fail(
      new VoiceError({
        reason: "provider-failed",
        message: "Deepgram failed to transcribe the audio",
      })
    )
  );
  expect(JSON.stringify(exit)).not.toContain(Redacted.value(KEY));
  await closed;
});

test("a normal provider close before audio ends fails instead of reporting a finished transcript", async () => {
  const { url } = fakeDeepgram({ closeEarly: true });

  const exit = await Effect.runPromiseExit(
    Stream.runCollect(snapshots(deepgramProvider({ url }).transcribe(KEY, Stream.never)))
  );

  expect(Exit.isFailure(exit) && JSON.stringify(exit)).toContain('"reason":"provider-failed"');
});

test("a slow transcript consumer has a bounded provider result buffer", async () => {
  const { url, closed } = fakeDeepgram({ flood: 1000, closeAfterFlood: true });

  const exit = await Effect.runPromiseExit(
    deepgramProvider({ url })
      .transcribe(KEY, Stream.never)
      .pipe(
        Stream.tap(() => Effect.promise(() => closed)),
        Stream.runDrain
      )
  );

  expect(Exit.isFailure(exit) && JSON.stringify(exit)).toContain("transcript buffer");
});

test("cancelling a transcription closes the provider socket and stops reading audio", async () => {
  const { url, opened, closed } = fakeDeepgram({ hang: true });
  const audioStarted = Deferred.makeUnsafe<void>();
  let stopped = false;

  const audio = Stream.unwrap(
    Deferred.succeed(audioStarted, undefined).pipe(Effect.as(Stream.never))
  ).pipe(
    Stream.ensuring(
      Effect.sync(() => {
        stopped = true;
      })
    )
  );

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fiber = yield* Stream.runDrain(deepgramProvider({ url }).transcribe(KEY, audio)).pipe(
          Effect.forkScoped
        );

        yield* Effect.promise(() => opened);
        yield* Deferred.await(audioStarted);
        yield* Fiber.interrupt(fiber);
        yield* Effect.promise(() => closed);
      })
    )
  );

  expect(stopped).toBe(true);
});
