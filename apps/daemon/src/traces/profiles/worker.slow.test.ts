import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { writeFile, mkdir, readdir, stat, symlink, link } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Profile, ProfileError, ProfileId, Timestamp } from "@polaris/protocol";
import { Schema } from "effect";
import { profileDirectory, profileJob } from "./workerClient.ts";
import { sampled } from "./parser.testing.ts";
import type { ProfileJob } from "./workerProtocol.ts";

const withWorker = async (
  run: (f: {
    root: string;
    job: (
      operation: ProfileJob["operation"],
      id?: string,
      profile?: Profile,
      patch?: Partial<ProfileJob>
    ) => ReturnType<typeof profileJob>;
    profile: Profile;
    directory: string;
  }) => Promise<void>
) => {
  const root = newTempDir("p4-worker-", { short: true });
  const id = ProfileId.make(crypto.randomUUID());

  const profile = Profile.make({
    id,
    command: "bun test",
    runtime: "bun",
    pid: 123,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 0,
    path: null,
    status: "recording",
    origin: "command",
  });

  const directory = await profileDirectory(root, "/checkout", id);

  const job = (
    operation: ProfileJob["operation"],
    selected: string = id,
    p?: Profile,
    patch: Partial<ProfileJob> = {}
  ) =>
    profileJob({
      root,
      checkout: "/checkout",
      active: [],
      maxBytes: 200 * 1024 * 1024,
      maxAgeMs: 7 * 86400_000,
      now: Date.now(),
      operation,
      id: selected,
      ...(p === undefined ? undefined : { profile: p }),
      ...patch,
    });

  try {
    await run({ root, job, profile, directory });
  } finally {
    await removeTempDirSettled(root);
  }
};

const retainedFiles = ["cpu.cpuprofile", "detail.json", "profile.json"];

const seedRetained = async (directory: string, profile: Profile, startedAt: number) => {
  const path = join(directory, "cpu.cpuprofile");

  const completed = Profile.make({
    ...profile,
    startedAt: Timestamp.make(new Date(startedAt).toISOString()),
    durationMs: 10,
    path,
    status: "completed",
  });

  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(path, JSON.stringify(sampled())),
    writeFile(join(directory, "detail.json"), JSON.stringify({ profile: completed })),
    writeFile(join(directory, "profile.json"), JSON.stringify(completed)),
  ]);

  return completed;
};

const retentionNow = Date.UTC(2026, 0, 9);

const dayMs = 86400_000;

test("retention removes aged artifacts and their parsed details, keeping fresh recordings", () =>
  withWorker(async ({ root, job, profile, directory }) => {
    const freshId = ProfileId.make(crypto.randomUUID());
    const fresh = await profileDirectory(root, "/checkout", freshId);

    const [, retained] = await Promise.all([
      seedRetained(directory, profile, retentionNow - 8 * dayMs),
      seedRetained(fresh, Profile.make({ ...profile, id: freshId }), retentionNow - dayMs),
    ]);

    expect(await job("list", profile.id, undefined, { now: retentionNow })).toEqual({
      profiles: [retained],
    });
    expect(await readdir(dirname(directory))).toEqual([freshId]);
    expect((await readdir(fresh)).sort()).toEqual(retainedFiles);
  }));

test("retention enforces the disk budget without pruning another checkout", () =>
  withWorker(async ({ root, job, profile, directory }) => {
    const otherCheckout = await profileDirectory(root, "/other", profile.id);

    await Promise.all([
      seedRetained(directory, profile, retentionNow - dayMs),
      seedRetained(otherCheckout, profile, retentionNow - dayMs),
    ]);

    expect(await job("list", profile.id, undefined, { now: retentionNow, maxBytes: 1 })).toEqual({
      profiles: [],
    });
    expect(await readdir(dirname(directory))).toEqual([]);
    expect((await readdir(otherCheckout)).sort()).toEqual(retainedFiles);
  }));

for (const { kind, create } of [
  { kind: "symlink", create: (from: string, to: string) => symlink(from, to) },
  { kind: "hardlink", create: (from: string, to: string) => link(from, to) },
])
  test(`raw ${kind}s are refused without changing their target`, () =>
    withWorker(async ({ root, job, profile, directory }) => {
      await job("start", profile.id, profile);
      const target = join(root, "external.json");
      await writeFile(target, JSON.stringify(sampled()), { mode: 0o644 });
      const originalMode = (await stat(target)).mode;
      await create(target, join(directory, "cpu.cpuprofile"));
      const result = await job("complete");
      expect("profile" in result && result.profile.status).toBe("failed");
      expect((await stat(target)).mode).toBe(originalMode);
      expect(await readdir(directory)).toEqual(["profile.json"]);
    }));

test(
  "50 MB CPU profiles are parsed and persisted in a worker while the Daemon event loop remains responsive",
  () =>
    withWorker(async ({ job, profile, directory }) => {
      await job("start", profile.id, profile);

      const cpu = {
        ...sampled(),
        endTime: 1000 + 1_000_000,
        samples: Array(1_000_000).fill(4),
        timeDeltas: Array(1_000_000).fill(1),
      };

      const raw = JSON.stringify(cpu);
      const bytes = 50_000_000;
      await writeFile(
        join(directory, "cpu.cpuprofile"),
        raw + " ".repeat(bytes - Buffer.byteLength(raw))
      );
      let last = performance.now();
      let maxGap = 0;
      let ticks = 0;

      const timer = setInterval(() => {
        const now = performance.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
        ticks++;
      }, 10);

      const started = performance.now();

      try {
        const result = await job("complete");
        expect("profile" in result && result.profile.status).toBe("completed");
        expect(ticks).toBeGreaterThan(5);
        console.log(
          JSON.stringify({
            bytes,
            elapsedMs: performance.now() - started,
            eventLoopMaxGapMs: maxGap,
            ticks,
          })
        );
      } finally {
        clearInterval(timer);
      }
    }),
  60000
);

test("filesystem failures return a storage error with an actionable permissions fix", () =>
  withWorker(async ({ root, job, profile }) => {
    const path = join(root, "not-a-directory");
    await writeFile(path, "file");

    const error = await job("list", profile.id, undefined, { root: path }).then(
      () => null,
      Schema.decodeUnknownSync(ProfileError)
    );

    expect(error?.code).toBe("E-PROFILE-UNAVAILABLE");
    expect(error?.fix).toContain("permissions");
  }));

for (const operation of ["get", "list"] as const)
  test(`P4-2: ${operation} recovers an orphan recording with a flushed artifact`, () =>
    withWorker(async ({ job, profile, directory }) => {
      await job("start", profile.id, profile);
      await writeFile(join(directory, "cpu.cpuprofile"), JSON.stringify(sampled()));
      const reply = await job(operation);
      expect(
        "profiles" in reply ? reply.profiles[0]!.status : "profile" in reply && reply.profile.status
      ).toBe("completed");
      const detail = await job("get");
      expect(
        "hotFunctions" in detail && detail.hotFunctions.find((f) => f.name === "leaf")?.selfMs
      ).toBe(5);
    }));

test("V-118/V-120: self-marked recordings are omitted from list and refused on get unless includeSelf is true", () =>
  withWorker(async ({ job, profile, directory }) => {
    await job("start", profile.id, profile, { self: true });
    await writeFile(join(directory, "self.cpuprofile"), JSON.stringify(sampled()));
    const completed = await job("complete");
    expect("profile" in completed && completed.profile.status).toBe("completed");
    expect(await readdir(directory)).toContain("self.marker");

    expect(await job("list")).toEqual({ profiles: [] });
    expect(await job("get")).toEqual({ selfRefused: true });

    const listed = await job("list", profile.id, undefined, { includeSelf: true });
    expect("profiles" in listed && listed.profiles.map((p) => p.id)).toEqual([profile.id]);
    expect("selfIds" in listed && listed.selfIds).toEqual([profile.id]);

    const detail = await job("get", profile.id, undefined, { includeSelf: true });
    expect("hotFunctions" in detail && detail.self).toBe(true);
    expect("hotFunctions" in detail && detail.profile.id).toBe(profile.id);
  }));
