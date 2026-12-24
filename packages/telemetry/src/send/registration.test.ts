import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodePublicKeys } from "../identity/installation.ts";
import { solveProofOfWork } from "../identity/proofOfWork.ts";
import {
  InstallationId,
  InstallationIdentityPublic,
  type InstallationProofOfWork,
} from "../identity/wire.ts";
import { postRegistration } from "./http.ts";
import { reportQueue } from "./queue.ts";
import {
  queuedRegistration,
  registerInstallation,
  type RegistrationStore,
  registrationWork,
} from "./registration.ts";
import { tempDir } from "./tempDir.testing.ts";

const identity = InstallationIdentityPublic.make({
  installationId: InstallationId.make("0".repeat(32)),
  publicKeys: { ed25519: "A".repeat(43), mlDsa44: "A".repeat(1750) },
  pow: { nonce: 0, difficultyBits: 17 },
});

const FIXED_NOW = Date.parse("2026-12-09T12:00:00Z");

const waitForAbort = (signal: AbortSignal, onEnter: () => void): Promise<never> =>
  new Promise((_, reject) => {
    onEnter();

    if (signal.aborted) {
      reject(signal.reason);

      return;
    }

    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

test.each(["17", "26.5", "27", "unavailable"])(
  "does not solve a missing increase or out-of-range registration target (%s)",
  async (bits) => {
    let posts = 0;

    const result = await postRegistration(
      async () => {
        posts++;

        return new Response(null, { status: 428, headers: { "Telemetry-PoW-Bits": bits } });
      },
      "https://telemetry.test/api",
      identity,
      new AbortController().signal,
      () => FIXED_NOW,
      {
        savedProof: undefined,
        solve: async () => {
          throw new Error("Invalid target must not start a solve");
        },
      }
    );

    expect(result.outcome).toBe("retry");
    expect(posts).toBe(1);
  }
);

const challenge = (bits: number) =>
  new Response(null, { status: 428, headers: { "Telemetry-PoW-Bits": String(bits) } });

const dayMs = 86_400_000;

const url = "https://telemetry.test/api";

test("a raised solve yields, stops at its time budget, and defers across restarts", async () => {
  const path = join(tempDir(), "reports.json");
  let time = FIXED_NOW;
  const now = () => time;
  let mono = 0;
  let fireBudget: (() => void) | undefined;
  let scheduledMs: number | undefined;
  const entered = Promise.withResolvers<void>();
  const { signal } = new AbortController();

  const work = queuedRegistration(reportQueue(path), identity, now, signal, 500, {
    monotonicNow: () => mono,
    schedule: (fn, ms) => {
      scheduledMs = ms;
      fireBudget = fn;

      return () => {
        fireBudget = undefined;
      };
    },
    solve: (_keys, bits, combined) => {
      const keys = decodePublicKeys(identity.publicKeys);
      const bytes = new Uint8Array(keys.ed25519.length + keys.mlDsa44.length);
      bytes.set(keys.ed25519);
      bytes.set(keys.mlDsa44, keys.ed25519.length);

      return solveProofOfWork(bytes, bits, combined, async () => {
        entered.resolve();
        mono += 500;
        fireBudget?.();
      });
    },
  });

  let posts = 0;

  const result = await postRegistration(
    async () => {
      posts++;

      return challenge(26);
    },
    url,
    identity,
    signal,
    now,
    work
  );

  await entered.promise;
  expect(scheduledMs).toBe(500);
  expect(result.outcome).toBe("retry");
  expect(posts).toBe(1);
  time += dayMs - 1;
  expect(queuedRegistration(reportQueue(path), identity, now, signal).deferred).toBe(true);
  const different = { ...identity, installationId: InstallationId.make("1".repeat(32)) };
  expect(queuedRegistration(reportQueue(path), different, now, signal).deferred).toBe(false);
  time++;
  expect(queuedRegistration(reportQueue(path), identity, now, signal).deferred).toBe(false);
});

test("cancelling a raised solve leaves neither a retry nor a timeout in the reopened queue", async () => {
  const path = join(tempDir(), "reports.json");
  const controller = new AbortController();
  const now = () => FIXED_NOW;
  const entered = Promise.withResolvers<void>();

  const work = queuedRegistration(reportQueue(path), identity, now, controller.signal, undefined, {
    schedule: () => () => {},
    solve: (_keys, _bits, combined) => waitForAbort(combined, () => entered.resolve()),
  });

  const interrupted = work.solve(26);
  await entered.promise;
  controller.abort();
  expect(await interrupted).toBeUndefined();
  expect(reportQueue(path).read(now()).registration).toBeUndefined();
});

const publicBytes = () => {
  const keys = decodePublicKeys(identity.publicKeys);

  return new Uint8Array([...keys.ed25519, ...keys.mlDsa44]);
};

/** Solves in slices of `batches` batches, on a clock that moves `batchMs` a batch. */
const slices = (
  work: RegistrationStore,
  batches: number,
  batchMs: number,
  keyBytes = publicBytes()
) => {
  const tried: Array<number> = [];
  let mono = 0;

  return {
    tried,
    solve: (bits: number, at: number, signal = new AbortController().signal) => {
      let left = batches;
      let expire = () => {};

      return queuedRegistration(work, identity, () => at, signal, batches * batchMs, {
        monotonicNow: () => mono,
        schedule: (fn) => {
          expire = fn;

          return () => {};
        },
        solve: (_keys, target, combined, resume) => {
          tried.push(resume.from);

          return solveProofOfWork(
            keyBytes,
            target,
            combined,
            async () => {
              mono += batchMs;
              left--;

              if (left === 0) expire();
            },
            resume
          );
        },
      }).solve(bits);
    },
  };
};

test("V-150: daily slices of a raised solve add up until it succeeds, across restarts", async () => {
  const bits = 18;
  const path = join(tempDir(), "registration-work.json");
  // This key's first valid 18-bit nonce is 10,158, so the whole search stays cheap.
  const keyBytes = publicBytes().fill(10, 0, 1);
  const whole = await solveProofOfWork(keyBytes, bits, undefined, async () => {});
  const batches = Math.ceil(whole.nonce / 512 / 3);
  let found: InstallationProofOfWork | undefined;
  let days = 0;

  while (found === undefined && days < 10) {
    const work = registrationWork(path);
    found = await slices(work, batches, 1, keyBytes).solve(bits, FIXED_NOW + days * dayMs);
    days++;
  }

  expect(found).toEqual(whole);
  expect(days).toBeGreaterThan(1);
  expect(registrationWork(path).read(FIXED_NOW).registration?.pow).toEqual(whole);
});

test("V-150: a target that rises and falls back resumes each target where it stopped", async () => {
  const run = slices(registrationWork(join(tempDir(), "registration-work.json")), 2, 1);

  await run.solve(25, FIXED_NOW);
  await run.solve(26, FIXED_NOW + dayMs);
  await run.solve(25, FIXED_NOW + 2 * dayMs);

  expect(run.tried).toEqual([0, 0, 1_024]);
});

test("V-150: a solve cut off by shutdown resumes from its last checkpoint, with no cooldown", async () => {
  const path = join(tempDir(), "registration-work.json");
  const controller = new AbortController();
  const work = registrationWork(path);
  let batches = 0;
  let mono = 0;

  const interrupted = queuedRegistration(work, identity, () => FIXED_NOW, controller.signal, 1e9, {
    monotonicNow: () => mono,
    schedule: () => () => {},
    solve: (_keys, bits, combined, resume) =>
      solveProofOfWork(
        publicBytes(),
        bits,
        combined,
        async () => {
          mono += 6_000;
          batches++;

          if (batches === 4) controller.abort();
        },
        resume
      ),
  });

  expect(await interrupted.solve(26)).toBeUndefined();

  const reopened = registrationWork(path);
  const next = slices(reopened, 1, 1);

  const later = queuedRegistration(
    reopened,
    identity,
    () => FIXED_NOW,
    new AbortController().signal
  );

  expect(later.deferred).toBe(false);
  await next.solve(26, FIXED_NOW);
  expect(next.tried).toEqual([1_536]);
});

test("V-150: a solve cancelled by withdrawn consent writes nothing after its file is cleared", async () => {
  const path = join(tempDir(), "registration-work.json");
  const controller = new AbortController();
  const work = registrationWork(path);
  let mono = 0;

  const solving = queuedRegistration(work, identity, () => FIXED_NOW, controller.signal, 1e9, {
    monotonicNow: () => mono,
    schedule: () => () => {},
    solve: (_keys, bits, combined, resume) =>
      solveProofOfWork(
        publicBytes(),
        bits,
        combined,
        async () => {
          mono += 60_000;

          if (mono < 180_000) return;
          controller.abort();
          work.clear();
        },
        resume
      ),
  });

  await solving.solve(26);
  expect(existsSync(path)).toBe(false);
});

test("V-150: work saved by a released app, without progress, still loads", () => {
  const path = join(tempDir(), "registration-work.json");
  const saved = { installationId: identity.installationId, retryAt: FIXED_NOW + 1 };
  writeFileSync(path, JSON.stringify(saved), { mode: 0o600 });

  expect(registrationWork(path).read(FIXED_NOW).registration).toEqual({
    ...saved,
    installationId: identity.installationId,
  });
});

test("diagnostics registration does not start raised work on a challenge", async () => {
  let posts = 0;

  const result = await postRegistration(
    async () => {
      posts++;

      return posts === 1 ? challenge(18) : new Response(null, { status: 204 });
    },
    url,
    identity,
    new AbortController().signal,
    () => FIXED_NOW
  );

  expect(result.outcome).toBe("retry");
  expect(posts).toBe(1);
});

test("senders sharing an identity register it once, even after one of them fails", async () => {
  const keys = {
    ...identity,
    secretKeys: { ed25519: new Uint8Array(), mlDsa44: new Uint8Array() },
  };

  let registeredId: string | undefined;
  let posts = 0;

  const shared = {
    registered: (id: string) => id === registeredId,
    markRegistered: (id: string) => {
      registeredId = id;
    },
    registration: registrationWork(join(tempDir(), "registration-work.json")),
  };

  const register = () =>
    registerInstallation(shared, keys, {
      request: async () => {
        posts++;

        return new Response(null, { status: posts === 1 ? 503 : 204 });
      },
      url,
      now: () => FIXED_NOW,
      signal: new AbortController().signal,
    });

  const outcomes = await Promise.all([register(), register(), register()]);

  expect(outcomes.map(({ outcome }) => outcome)).toEqual(["failed", "registered", "registered"]);
  expect(posts).toBe(2);
});
