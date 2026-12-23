import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ManagedServerPhase, type ManagedServerStatus } from "@polaris/protocol";
import { Match, Predicate } from "effect";
import type { ManagedModel, PinnedFile } from "./catalog.ts";
import { ManagedServer, IDLE_UNLOAD_MS, type Timers } from "./server.ts";
import type { ManagedProcess, Spawn } from "./process.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const MODEL_BYTES = Buffer.from("tiny next-edit model".repeat(40));

const ASSET_BYTES = Buffer.from("tar.gz of a server build".repeat(10));

const pinned = (name: string, bytes: Buffer): PinnedFile => ({
  name,
  url: `https://publisher.example/${name}`,
  sizeBytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

const model: ManagedModel = {
  id: "sweep-next-edit-1.5b",
  name: "Sweep Next-Edit 1.5B",
  alias: "sweep-next-edit-1.5b-q8_0",
  sizeBytes: MODEL_BYTES.length,
  serverBytes: ASSET_BYTES.length,
  memoryBytes: 2_600_000_000,
  licence: "Apache-2.0",
  publisher: "fixture",
  file: pinned("sweep.gguf", MODEL_BYTES),
};

const ZETA_BYTES = Buffer.from("a bigger next-edit model".repeat(60));

const zeta: ManagedModel = {
  ...model,
  id: "zeta-2.1",
  name: "Zeta 2.1",
  alias: "zeta-2.1-q4_k_m",
  sizeBytes: ZETA_BYTES.length,
  memoryBytes: 8_700_000_000,
  file: pinned("zeta.gguf", ZETA_BYTES),
};

const asset = pinned("llama-fixture.tar.gz", ASSET_BYTES);

const catalog = { models: { "sweep-next-edit-1.5b": model, "zeta-2.1": zeta }, asset };

/** A clock the test advances by hand; timers fire in order of their due time. */
const fakeClock = () => {
  let now = 0;
  const pending = new Map<number, { readonly at: number; readonly run: () => void }>();
  let next = 0;

  const pendingWaiters: Array<{ readonly min: number; readonly resolve: () => void }> = [];

  const timers: Timers = {
    after: (run, ms) => {
      const id = next++;
      pending.set(id, { at: now + ms, run });

      for (let i = pendingWaiters.length - 1; i >= 0; i--) {
        if (pending.size >= pendingWaiters[i]!.min) {
          pendingWaiters[i]!.resolve();
          pendingWaiters.splice(i, 1);
        }
      }

      return () => {
        pending.delete(id);
      };
    },
    now: () => now,
  };

  const waitForPending = (min: number) =>
    pending.size >= min
      ? Promise.resolve()
      : new Promise<void>((resolve) => pendingWaiters.push({ min, resolve }));

  const advance = async (ms: number) => {
    const until = now + ms;

    while (true) {
      const due = [...pending.entries()]
        .filter(([, entry]) => entry.at <= until)
        .sort(([, a], [, b]) => a.at - b.at)[0];

      if (due === undefined) break;

      pending.delete(due[0]);
      now = due[1].at;
      due[1].run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    now = until;
  };

  return { timers, advance, pending: () => pending.size, waitForPending };
};

/** Fake llama-server processes: the test decides when each listens or dies. */
const fakeProcesses = () => {
  const spawned: Array<{
    readonly args: ReadonlyArray<string>;
    readonly exit: (code: number | null) => void;
    killed: boolean;
    healthy: boolean;
  }> = [];

  const spawnWaiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];

  const spawn: Spawn = (_command, args) => {
    const exited = Promise.withResolvers<number | null>();

    const entry = {
      args,
      exit: (code: number | null) => exited.resolve(code),
      killed: false,
      healthy: false,
    };

    spawned.push(entry);

    for (let i = spawnWaiters.length - 1; i >= 0; i--) {
      if (spawned.length >= spawnWaiters[i]!.count) {
        spawnWaiters[i]!.resolve();
        spawnWaiters.splice(i, 1);
      }
    }

    const child: ManagedProcess = {
      pid: spawned.length,
      stderr: new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode("load: ggml_metal_init\nerror: out of memory\n")
          );
          controller.close();
        },
      }),
      exited: exited.promise,
      kill: () => {
        entry.killed = true;
        exited.resolve(null);
      },
    };

    return child;
  };

  const health = async (_url: string, alias: string) =>
    (alias === model.alias || alias === zeta.alias) &&
    spawned.at(-1)?.healthy === true &&
    !spawned.at(-1)?.killed;

  const waitForSpawn = (count = 1) =>
    spawned.length >= count
      ? Promise.resolve()
      : new Promise<void>((resolve) => spawnWaiters.push({ count, resolve }));

  return { spawn, health, spawned, waitForSpawn };
};

const scratch = () => newTempDir("pl-managed-");

/** The build and the model already in the folder, as after a finished setup. */
const installed = (dir: string) => {
  mkdirSync(join(dir, "llama-b11429"), { recursive: true });
  writeFileSync(join(dir, "llama-b11429", "llama-server"), "#!/bin/sh\n");
  writeFileSync(join(dir, "sweep.gguf"), MODEL_BYTES);
};

const make = (dir: string) => {
  const clock = fakeClock();
  const processes = fakeProcesses();
  const statuses: ManagedServerStatus[] = [];

  const server = new ManagedServer({
    defaultDir: dir,
    platform: "darwin",
    arch: "arm64",
    catalog,
    fetch: async (url) => {
      const bytes = url.endsWith(model.file.name)
        ? MODEL_BYTES
        : url.endsWith(zeta.file.name)
          ? ZETA_BYTES
          : ASSET_BYTES;

      return new Response(new Uint8Array(bytes), { status: 200 });
    },
    extract: async (_archive, target) => {
      mkdirSync(join(target, "llama-b11429"), { recursive: true });
      writeFileSync(join(target, "llama-b11429", "llama-server"), "#!/bin/sh\n");
    },
    spawn: processes.spawn,
    health: processes.health,
    timers: clock.timers,
    free: async () => 100 * 1024 ** 3,
    port: async () => 43210,
    rss: async () => 123_456_789,
  });

  const statusWaiters: Array<{
    readonly match: (status: ManagedServerStatus) => boolean;
    readonly resolve: (status: ManagedServerStatus) => void;
  }> = [];

  server.watch((status) => {
    statuses.push(status);

    for (let i = statusWaiters.length - 1; i >= 0; i--) {
      if (statusWaiters[i]!.match(status)) {
        statusWaiters[i]!.resolve(status);
        statusWaiters.splice(i, 1);
      }
    }
  });

  const waitForStatus = async (match: (status: ManagedServerStatus) => boolean) => {
    const existing = statuses.at(-1);

    if (existing !== undefined && match(existing)) return existing;

    return new Promise<ManagedServerStatus>((resolve) => statusWaiters.push({ match, resolve }));
  };

  return { server, clock, processes, statuses, waitForStatus };
};

const phase = (status: ManagedServerStatus) => status.phase._tag;

const cases = ManagedServerPhase.cases;

const failureReason = (status: ManagedServerStatus) =>
  Match.value(status.phase).pipe(
    Match.tag("Failed", (failed) => failed.reason),
    Match.orElse(() => null)
  );

const failureLog = (status: ManagedServerStatus) =>
  Match.value(status.phase).pipe(
    Match.tag("Failed", (failed) => failed.log),
    Match.orElse(() => null)
  );

/** The status once a model found in the folder has been hashed. */
const verified = async (
  server: ManagedServer,
  waitForStatus: (match: (status: ManagedServerStatus) => boolean) => Promise<ManagedServerStatus>,
  dir?: string
) => {
  const initial = await server.status(dir);

  if (phase(initial) !== "Verifying") return initial;

  return waitForStatus((status) => phase(status) !== "Verifying");
};

test("setup downloads the build and the model, then the server is stopped until a request", async () => {
  const dir = scratch();

  try {
    const { server, statuses, waitForStatus } = make(dir);
    expect(phase(await server.status())).toBe("Absent");
    await server.setup();
    await waitForStatus((status) => phase(status) === "Stopped");
    expect(phase(await server.status())).toBe("Stopped");
    expect(existsSync(join(dir, "sweep.gguf"))).toBe(true);
    expect(existsSync(join(dir, "llama-b11429", "llama-server"))).toBe(true);
    expect(existsSync(join(dir, asset.name))).toBe(false);
    const seen = statuses.map(phase);
    expect(seen).toContain("Downloading");
    expect(seen.lastIndexOf("Verifying")).toBeGreaterThan(seen.indexOf("Downloading"));
    expect(server.endpoint()).toEqual({
      kind: "openai",
      url: "http://127.0.0.1:43210",
      models: [model.alias],
      managed: true,
    });
  } finally {
    removeTempDir(dir);
  }
});

test("a model already in the chosen folder is verified in the background, then counts as downloaded", async () => {
  const dir = scratch();

  try {
    installed(dir);
    const { server, statuses, waitForStatus } = make(dir);
    expect(phase(await server.status(dir))).toBe("Verifying");
    const status = await verified(server, waitForStatus, dir);
    expect(phase(status)).toBe("Stopped");
    expect(status.endpoint?.url).toBe("http://127.0.0.1:43210");
    expect(statuses.map(phase)).toEqual(["Verifying", "Stopped"]);
  } finally {
    removeTempDir(dir);
  }
});

test("a model file with the wrong bytes isn't downloaded, and one changed after the check refuses to start", async () => {
  const dir = scratch();

  try {
    installed(dir);
    writeFileSync(join(dir, "sweep.gguf"), Buffer.from("x".repeat(MODEL_BYTES.length)));
    const { server, processes, waitForStatus } = make(dir);
    expect(failureReason(await verified(server, waitForStatus))).toBe("checksum-mismatch");
    await server.remove();
    installed(dir);
    expect(phase(await verified(server, waitForStatus))).toBe("Stopped");
    writeFileSync(join(dir, "sweep.gguf"), MODEL_BYTES.subarray(1));

    const refused = await server.start().then(
      () => null,
      (error: Error) => error.message
    );

    expect(refused).toBe(`sweep.gguf in ${dir} doesn't match its checksum`);
    expect(processes.spawned).toHaveLength(0);
    expect(failureReason(await server.status())).toBe("checksum-mismatch");
  } finally {
    removeTempDir(dir);
  }
});

test("the first request starts the server lazily and idling 15 minutes unloads it", async () => {
  const dir = scratch();

  try {
    installed(dir);
    const { server, clock, processes, waitForStatus } = make(dir);
    await verified(server, waitForStatus);
    const started = server.start();
    await processes.waitForSpawn(1);
    expect(phase(await server.status())).toBe("Starting");
    expect(processes.spawned[0]?.args).toContain("--alias");
    expect(processes.spawned[0]?.args).toContain("--cache-reuse");
    processes.spawned[0]!.healthy = true;
    await clock.advance(500);
    await started;
    expect(phase(await server.status())).toBe("Serving");
    expect((await server.status()).memoryBytes).toBe(123_456_789);
    expect(server.ownsUrl("http://127.0.0.1:43210")).toBe(true);
    expect(server.ownsUrl("http://127.0.0.1:8080")).toBe(false);

    await clock.advance(IDLE_UNLOAD_MS - 1000);
    server.touch();
    await clock.advance(IDLE_UNLOAD_MS - 1000);
    expect(phase(await server.status())).toBe("Serving");
    await clock.advance(2000);
    await waitForStatus((status) => phase(status) === "Stopped");
    expect(phase(await server.status())).toBe("Stopped");
    expect(processes.spawned[0]?.killed).toBe(true);

    const again = server.start();
    await processes.waitForSpawn(2);
    await clock.waitForPending(2);
    expect(processes.spawned).toHaveLength(2);
    processes.spawned[1]!.healthy = true;
    await clock.advance(500);
    await again;
    expect(phase(await server.status())).toBe("Serving");
  } finally {
    removeTempDir(dir);
  }
});

test("the load time is reported while it serves and forgotten once it unloads", async () => {
  const dir = scratch();

  try {
    installed(dir);
    const { server, clock, processes, waitForStatus } = make(dir);
    await verified(server, waitForStatus);
    expect(server.isServing()).toBe(false);
    const started = server.start();
    await processes.waitForSpawn(1);
    expect((await server.status()).loadMs).toBeNull();
    await clock.advance(1000);
    processes.spawned[0]!.healthy = true;
    await clock.advance(500);
    await started;
    expect(server.isServing()).toBe(true);
    expect((await server.status()).loadMs).toBe(1500);

    await clock.advance(IDLE_UNLOAD_MS + 1);
    await waitForStatus((status) => phase(status) === "Stopped");
    expect(phase(await server.status())).toBe("Stopped");
    expect((await server.status()).loadMs).toBeNull();
  } finally {
    removeTempDir(dir);
  }
});

test("a crash restarts with doubling backoff, then gives up with the server's last lines", async () => {
  const dir = scratch();

  try {
    installed(dir);
    const { server, clock, processes, waitForStatus } = make(dir);
    await verified(server, waitForStatus);
    const started = server.start();
    started.catch(() => {});
    await processes.waitForSpawn(1);
    await clock.waitForPending(2);
    processes.spawned[0]!.healthy = true;
    await clock.advance(500);
    await started;

    const backoff1 = waitForStatus((status) => phase(status) === "Backoff");
    processes.spawned[0]!.exit(1);
    expect((await backoff1).phase).toEqual(cases.Backoff.make({ attempt: 1, retryInMs: 1000 }));
    await clock.advance(999);
    expect(processes.spawned).toHaveLength(1);
    await clock.advance(1);
    await processes.waitForSpawn(2);
    expect(processes.spawned).toHaveLength(2);
    expect(phase(await server.status())).toBe("Starting");

    const backoff2 = waitForStatus(
      (status) => Predicate.isTagged(status.phase, "Backoff") && status.phase.attempt === 2
    );

    processes.spawned[1]!.exit(1);
    expect((await backoff2).phase).toEqual(cases.Backoff.make({ attempt: 2, retryInMs: 2000 }));

    let count = 2;

    for (const [index, wait] of ([2000, 4000, 8000] as const).entries()) {
      await clock.advance(wait);
      await processes.waitForSpawn(++count);

      const next =
        index === 2
          ? waitForStatus((status) => phase(status) === "Failed")
          : waitForStatus(
              (status) =>
                Predicate.isTagged(status.phase, "Backoff") && status.phase.attempt === index + 3
            );

      processes.spawned.at(-1)!.exit(1);
      await next;
    }

    const status = await server.status();
    expect(phase(status)).toBe("Failed");
    expect(failureLog(status)).toEqual(["load: ggml_metal_init", "error: out of memory"]);
    expect(processes.spawned).toHaveLength(5);
  } finally {
    removeTempDir(dir);
  }
});

test("turning it off stops the process and cancels a pending restart", async () => {
  const dir = scratch();

  try {
    installed(dir);
    const { server, clock, processes, waitForStatus } = make(dir);
    await verified(server, waitForStatus);
    const started = server.start();
    started.catch(() => {});
    await processes.waitForSpawn(1);
    await clock.waitForPending(2);
    processes.spawned[0]!.healthy = true;
    await clock.advance(500);
    await started;
    const backedOff = waitForStatus((status) => phase(status) === "Backoff");
    processes.spawned[0]!.exit(1);
    await backedOff;
    expect(phase(await server.status())).toBe("Backoff");
    server.stop();
    expect(phase(await server.status())).toBe("Stopped");
    await clock.advance(60_000);
    expect(processes.spawned).toHaveLength(1);
    expect(clock.pending()).toBe(0);
  } finally {
    removeTempDir(dir);
  }
});

test("remove deletes the model and the build and the status is absent again", async () => {
  const dir = scratch();

  try {
    installed(dir);
    const { server, waitForStatus } = make(dir);
    expect(phase(await verified(server, waitForStatus))).toBe("Stopped");
    await server.remove();
    expect(phase(await server.status())).toBe("Absent");
    expect(existsSync(join(dir, "sweep.gguf"))).toBe(false);
    expect(existsSync(join(dir, "llama-b11429"))).toBe(false);
  } finally {
    removeTempDir(dir);
  }
});

test("Sweep is the default everywhere; Zeta is downloaded only when asked for", async () => {
  const dir = scratch();

  try {
    const { server } = make(dir);
    expect((await server.status()).model.id).toBe("sweep-next-edit-1.5b");
    expect((await server.status(null, "zeta-2.1")).model).toMatchObject({
      id: "zeta-2.1",
      memoryBytes: zeta.memoryBytes,
    });
    await server.setup(null, "zeta-2.1");
    expect(existsSync(join(dir, "zeta.gguf"))).toBe(true);
    expect(existsSync(join(dir, "sweep.gguf"))).toBe(false);
    expect(phase(await server.status(null, "zeta-2.1"))).toBe("Stopped");
    expect(server.endpoint()?.models).toEqual([zeta.alias]);
    // Switching the preference back to Sweep reads that model's own state: not downloaded.
    expect(phase(await server.status(null, null))).toBe("Absent");
  } finally {
    removeTempDir(dir);
  }
});

test("a platform without a build, or a machine too small, is unsupported", async () => {
  const dir = scratch();

  try {
    const windows = new ManagedServer({ defaultDir: dir, platform: "win32", arch: "x64" });
    expect((await windows.status()).phase).toEqual(cases.Unsupported.make({ reason: "platform" }));

    const pi = new ManagedServer({
      defaultDir: dir,
      platform: "linux",
      arch: "arm64",
      tooSmall: true,
    });

    expect((await pi.status()).phase).toEqual(cases.Unsupported.make({ reason: "too-small" }));
    await pi.setup();
    expect((await pi.status()).phase._tag).toBe("Unsupported");
  } finally {
    removeTempDir(dir);
  }
});
