import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { ProfileDetail } from "@polaris/protocol";
import { createRecording } from "./recording.testing.ts";
import { sampled } from "./parser.testing.ts";
import { profileJob } from "./workerClient.ts";

const ARTIFACT_LIMIT = 64 * 1024 * 1024;

test.each([
  { over: 0, status: "completed", kept: ["cpu.cpuprofile", "detail.json", "profile.json"] },
  { over: 1, status: "failed", kept: ["profile.json"] },
] as const)(
  "P4-6: the profile worker reads an artifact of at most 64 MiB ($over bytes over: $status)",
  async ({ over, status, kept }) => {
    const root = newTempDir("profile-bound-", { short: true });

    try {
      const { directory, id } = await createRecording(root);
      const raw = JSON.stringify(sampled());
      await writeFile(join(directory, "cpu.cpuprofile"), raw.padEnd(ARTIFACT_LIMIT + over));

      const reply = await profileJob({
        root,
        checkout: "/checkout",
        operation: "complete",
        id,
        active: [id],
        now: Date.now(),
        maxBytes: 200 * 1024 * 1024,
        maxAgeMs: 7 * 86400_000,
      });

      expect("profile" in reply && reply.profile.status).toBe(status);
      expect((await readdir(directory)).sort()).toEqual([...kept]);
    } finally {
      await removeTempDirSettled(root);
    }
  },
  60_000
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
