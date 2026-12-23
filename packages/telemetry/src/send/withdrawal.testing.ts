import type { TelemetryTiers } from "@polaris/protocol";
import { resolveConsent, type ResolvedConsent } from "../consent.ts";
import { ProfileId } from "../schema.ts";
import type { ReportDraft } from "./delivery.ts";
import type { SenderIdentity } from "./identity.ts";
import { reportQueue } from "./queue.ts";
import { base, entry, hourMs, report } from "./queue.testing.ts";

export const ALL_TIERS: TelemetryTiers = {
  usageMetrics: true,
  crashReports: true,
  cpuProfiles: true,
};

/** The notice is still pending, so Reports queue and nothing is sent. */
export const heldWith = (tiers: Partial<TelemetryTiers> = {}): ResolvedConsent =>
  resolveConsent(
    { ...ALL_TIERS, ...tiers, explicit: true, noticeDismissedAt: null },
    {},
    { channel: "stable", isDevelopment: false }
  );

export const profileAt = (index: number) => ProfileId.make(index.toString(16).padStart(32, "0"));

/** The hour `index` hours after `base`, with data of all three tiers. */
export const fullDraft = (index: number): ReportDraft => {
  const { installationId: _, ...draft } = report(base + index * hourMs, [entry]);

  return {
    ...draft,
    errors: [{ tag: "harness-timeout", count: 2 }],
    cpuProfileId: profileAt(index),
  };
};

/** Held Reports never sign, so the identity has nothing to give. */
export const noIdentity: SenderIdentity = {
  ids: async () => ({ ids: [] }),
  peekId: async () => undefined,
  getOrCreate: () => Promise.reject(new Error("held Reports must not mint keys")),
  reset: async () => ({ ids: [] }),
  registered: () => false,
  markRegistered: () => {},
  forgetRegistration: () => {},
};

/** The hours in the queue file, and which tiers' data each still holds. */
export const savedTiers = (path: string) =>
  reportQueue(path)
    .read(base)
    .reports.flatMap((saved) =>
      saved.kind === "hourly"
        ? [
            {
              hour: (Date.parse(saved.hour) - base) / hourMs,
              usageMetrics: saved.usage.length > 0,
              crashReports: saved.errors.length > 0,
              cpuProfiles: saved.cpuProfileId !== undefined,
            },
          ]
        : []
    );
