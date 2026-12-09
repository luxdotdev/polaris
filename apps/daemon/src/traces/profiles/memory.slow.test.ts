import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { Profile, ProfileDetail, ProfileId, Timestamp } from "@polaris/protocol";
import { profileDirectory, profileJob } from "./workerClient.ts";

const Measurement = Schema.Struct({
  elapsedMs: Schema.Number,
  peakRssMiB: Schema.Number,
  status: Schema.String,
});

const createRecording = async (root: string) => {
  const id = ProfileId.make(crypto.randomUUID());
  const directory = await profileDirectory(root, "/checkout", id);
  await mkdir(directory, { recursive: true });

  const profile = Profile.make({
    id,
    command: "node memory",
    runtime: "node",
    pid: 123,
    turn: null,
    startedAt: Timestamp.make(new Date(Date.now() - 60_000).toISOString()),
    durationMs: 0,
    path: null,
    status: "recording",
  });

  await writeFile(join(directory, "profile.json"), JSON.stringify(profile));

  return { directory, id };
};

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

test("the profile worker retains rows and names across detail cache write chunks", async () => {
  const root = newTempDir("profile-cache-", { short: true });

  try {
    const { directory, id } = await createRecording(root);
    const names = Array.from({ length: 600 }, (_, i) => `frame ${i} "東京"`);

    const nodes = names.map((functionName, id) => ({
      id,
      callFrame: { functionName, url: "", lineNumber: -1 },
    }));

    const samples = nodes.map(({ id }) => id);
    const timeDeltas = samples.map(() => 1000);

    await writeFile(
      join(directory, "cpu.cpuprofile"),
      JSON.stringify({ startTime: 0, endTime: samples.length * 1000, nodes, samples, timeDeltas })
    );
    await profileJob({
      root,
      checkout: "/checkout",
      operation: "complete",
      id,
      active: [id],
      now: Date.now(),
      maxBytes: 200 * 1024 * 1024,
      maxAgeMs: 7 * 86400_000,
    });

    const detail = Schema.decodeUnknownSync(Schema.fromJsonString(ProfileDetail))(
      await readFile(join(directory, "detail.json"), "utf8")
    );

    expect(detail.hotFunctions.map((fn) => fn.name)).toEqual(names);
    expect(detail.nodes.map((node) => node.functionIndex)).toEqual(samples);
    expect(detail.hotPath).toEqual([0]);
  } finally {
    await removeTempDirSettled(root);
  }
});
