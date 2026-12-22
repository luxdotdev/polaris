import { expect, test } from "bun:test";
import { join } from "node:path";
import { decodePublicKeys } from "../identity/installation.ts";
import { solveProofOfWork } from "../identity/proofOfWork.ts";
import { InstallationId, InstallationIdentityPublic } from "../identity/wire.ts";
import { postRegistration } from "./http.ts";
import { reportQueue } from "./queue.ts";
import { queuedRegistration } from "./registration.ts";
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
