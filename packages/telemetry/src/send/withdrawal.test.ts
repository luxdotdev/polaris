import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createDelivery } from "./delivery.ts";
import { base, hourMs } from "./queue.testing.ts";
import { tempDir } from "./tempDir.testing.ts";
import {
  ALL_TIERS,
  fullDraft,
  heldWith,
  noIdentity,
  profileAt,
  savedTiers,
} from "./withdrawal.testing.ts";

const heldSender = () => {
  const queuePath = join(tempDir(), "reports.json");

  const open = (consent = heldWith()) =>
    createDelivery({ queuePath, identity: noIdentity, now: () => base + 2 * hourMs }, consent);

  return { queuePath, open };
};

test("withdrawing one tier removes its queued data from disk and keeps the rest", async () => {
  const { queuePath, open } = heldSender();
  const delivery = open();
  await delivery.tick({ collect: async () => [fullDraft(0), fullDraft(1)] });

  delivery.updateConsent(heldWith({ crashReports: false }));
  expect(readFileSync(queuePath, "utf8")).not.toContain("harness-timeout");
  expect(savedTiers(queuePath)).toEqual([
    { ...ALL_TIERS, hour: 0, crashReports: false },
    { ...ALL_TIERS, hour: 1, crashReports: false },
  ]);

  delivery.updateConsent(heldWith({ crashReports: false, usageMetrics: false }));
  expect(readFileSync(queuePath, "utf8")).not.toContain("codex");
  expect(savedTiers(queuePath).map((saved) => saved.cpuProfiles)).toEqual([true, true]);

  delivery.updateConsent(
    heldWith({ usageMetrics: false, crashReports: false, cpuProfiles: false })
  );
  expect(existsSync(queuePath)).toBe(false);
});

test("a tier turned off and on while Reports are collected keeps only the other tiers", async () => {
  const { queuePath, open } = heldSender();
  const delivery = open();
  const acknowledged: Array<string> = [];

  await delivery.tick({
    collect: async () => {
      delivery.updateConsent(heldWith({ crashReports: false }));
      delivery.updateConsent(heldWith());

      return [fullDraft(0)];
    },
    onProfileQueued: (id) => acknowledged.push(id),
  });

  expect(savedTiers(queuePath)).toEqual([{ ...ALL_TIERS, hour: 0, crashReports: false }]);
  expect(acknowledged).toEqual([profileAt(0)]);
});

test("Reports whose queue write failed are queued on the next tick, and only then acknowledged", async () => {
  const { queuePath, open } = heldSender();
  const delivery = open();
  const acknowledged: Array<string> = [];
  const onProfileQueued = (id: string) => acknowledged.push(id);

  const failing = delivery.tick({
    collect: async () => {
      // A directory in the file's place makes the atomic rename fail.
      mkdirSync(queuePath);

      return [fullDraft(0)];
    },
    onProfileQueued,
  });

  const outcome = await failing.then(
    () => "queued",
    () => "failed"
  );

  expect(outcome).toBe("failed");
  expect(acknowledged).toEqual([]);
  rmSync(queuePath, { recursive: true });

  await delivery.tick({ collect: async () => [], onProfileQueued });
  expect(savedTiers(queuePath)).toEqual([{ ...ALL_TIERS, hour: 0 }]);
  expect(acknowledged).toEqual([profileAt(0)]);
});

test("a reset while Reports are collected drops them", async () => {
  const { queuePath, open } = heldSender();
  const delivery = open();

  await delivery.tick({
    collect: async () => {
      await delivery.reset();

      return [fullDraft(0)];
    },
  });

  expect(existsSync(queuePath)).toBe(false);
});

test("a withdrawal the last process didn't finish is applied when the queue is next opened", async () => {
  const { queuePath, open } = heldSender();
  await open().tick({ collect: async () => [fullDraft(0)] });

  open(heldWith({ crashReports: false })).status();
  expect(readFileSync(queuePath, "utf8")).not.toContain("harness-timeout");
});

test("a withdrawal deletes a queue file it can't read", async () => {
  const { queuePath, open } = heldSender();
  await Bun.write(queuePath, '{"reports":["harness-timeout"]}');

  open().updateConsent(heldWith({ crashReports: false }));
  expect(existsSync(queuePath)).toBe(false);
});
