/**
 * Live Deepgram smoke test: with `POLARIS_DEEPGRAM_SMOKE_KEY` set on macOS,
 * transcribes speech from `/usr/bin/say` against the real Deepgram endpoint.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Exit, Redacted, Stream } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { deepgramProvider } from "./deepgram.ts";
import { snapshots } from "./provider.ts";

const smokeKey = process.env.POLARIS_DEEPGRAM_SMOKE_KEY;

test.skipIf(smokeKey === undefined || process.platform !== "darwin")(
  "real Deepgram transcribes speech from say",
  async () => {
    const dir = newTempDir("pl-dg-");

    try {
      const wav = join(dir, "speech.wav");

      const said = Bun.spawnSync([
        "/usr/bin/say",
        "-o",
        wav,
        "--data-format=LEI16@16000",
        "Polaris, run the tests.",
      ]);

      expect(said.exitCode).toBe(0);
      // The WAV header is 44 bytes or more; Deepgram ignores a few stray samples.
      const audio = readFileSync(wav).subarray(44);

      const chunks = Array.from({ length: Math.ceil(audio.length / 3200) }, (_, i) =>
        audio.subarray(i * 3200, (i + 1) * 3200)
      );

      const exit = await Effect.runPromiseExit(
        Stream.runCollect(
          snapshots(
            deepgramProvider().transcribe(
              Redacted.make(smokeKey ?? ""),
              Stream.fromIterable(chunks)
            )
          )
        )
      );

      expect(Exit.isSuccess(exit) ? exit.value.at(-1)?.finalText.toLowerCase() : exit).toContain(
        "tests"
      );
    } finally {
      removeTempDir(dir);
    }
  },
  30_000
);
