import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { createRecording } from "./recording.testing.ts";

const Measurement = Schema.Struct({
  elapsedMs: Schema.Number,
  peakRssMiB: Schema.Number,
  status: Schema.String,
});

// Peak RSS follows the machine's memory and its garbage collector: memory.slow.test.ts checks the bounds.
test.each([false, true])(
  "P4-6: largest in-bounds artifact stays below 700 MiB peak RSS in the real profile worker (out-of-order: %s)",
  async (outOfOrder) => {
    const root = newTempDir("profile-memory-", { short: true });

    try {
      const { directory, id } = await createRecording(root);

      const nodes = Array.from({ length: 200_000 }, (_, i) => ({
        id: i,
        callFrame: {
          functionName: i % 2 === 0 ? `f${i}` : "",
          url: "file:///checkout/memory.ts",
          lineNumber: i,
        },
        children:
          i < 254 ? [i + 1] : i === 254 ? Array.from({ length: 199_745 }, (_, j) => j + 255) : [],
      }));

      const raw = JSON.stringify({
        startTime: 0,
        endTime: 2_000_000,
        nodes,
        samples: Array.from({ length: 2_000_000 }, (_, i) =>
          Math.min(255 + Math.floor(i / 10), 199_999)
        ),
        timeDeltas: outOfOrder
          ? Array.from({ length: 2_000_000 }, (_, i) => (i % 2 === 0 ? 3 : -1))
          : Array(2_000_000).fill(1),
      });

      const bytes = 64 * 1024 * 1024;
      await writeFile(
        join(directory, "cpu.cpuprofile"),
        raw + " ".repeat(bytes - Buffer.byteLength(raw))
      );

      const child = Bun.spawn(
        [process.execPath, join(import.meta.dir, "memory.probe.ts"), root, id],
        { stdout: "pipe", stderr: "pipe" }
      );

      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);

      const measurement = Schema.decodeUnknownSync(Schema.fromJsonString(Measurement))(stdout);
      console.log(
        JSON.stringify({
          artifactBytes: bytes,
          cpuNodes: nodes.length,
          samples: 2_000_000,
          depth: 256,
          outOfOrder,
          ...measurement,
        })
      );
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(measurement.status).toBe("completed");
      expect(measurement.peakRssMiB).toBeLessThan(700);
    } finally {
      await removeTempDirSettled(root);
    }
  },
  60000
);
