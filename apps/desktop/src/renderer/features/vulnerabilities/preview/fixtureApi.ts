/**
 * A `VulnerabilitiesApi` over in-memory records, as the Daemon answers: a Snapshot, then a
 * Changed per dismiss or reopen. It records every dismissal it was asked for, for tests.
 */
import {
  Actor,
  Dismissal,
  type Sweep,
  type Vulnerability,
  VulnerabilityFeedItem,
  VulnerabilityList,
} from "@polaris/protocol";
import type { DismissInput, VulnerabilitiesApi, Watch } from "../data/api.ts";
import { fixtureSweeps, fixtureVulnerabilities, patchVulnerability } from "./records.ts";

export interface FixtureApi extends VulnerabilitiesApi {
  readonly dismissed: ReadonlyArray<DismissInput>;
}

export const fixtureVulnerabilitiesApi = (
  records: {
    readonly vulnerabilities: ReadonlyArray<Vulnerability>;
    readonly sweeps: ReadonlyArray<Sweep>;
  } = { vulnerabilities: fixtureVulnerabilities(Date.now()), sweeps: fixtureSweeps(Date.now()) }
): FixtureApi => {
  let vulnerabilities = records.vulnerabilities;
  const watchers = new Set<Watch<VulnerabilityFeedItem>>();
  const dismissed: DismissInput[] = [];

  const change = (next: Vulnerability) => {
    vulnerabilities = vulnerabilities.map((v) => (v.id === next.id ? next : v));
    const item = VulnerabilityFeedItem.cases.Changed.make({ vulnerabilities: [next], sweeps: [] });

    for (const w of watchers) w.next(item);

    return { ok: true as const, value: next };
  };

  const find = (id: string) => vulnerabilities.find((v) => v.id === id);

  return {
    dismissed,
    watch: (_, on) => {
      watchers.add(on);
      queueMicrotask(() =>
        on.next(
          VulnerabilityFeedItem.cases.Snapshot.make({
            list: new VulnerabilityList({ vulnerabilities, sweeps: records.sweeps }),
          })
        )
      );

      return () => void watchers.delete(on);
    },
    dismiss: async (_, input) => {
      dismissed.push(input);
      const v = find(input.vulnerabilityId);

      if (v === undefined)
        return { ok: false, error: { code: "NotFound", message: "No such vulnerability" } };

      return change(
        patchVulnerability(v, {
          status: "dismissed",
          proposedDismissal: null,
          dismissal: new Dismissal({
            reason: input.reason,
            note: input.note,
            by: Actor.cases.Client.make({}),
            at: new Date().toISOString(),
            imported: null,
          }),
        })
      );
    },
    reopen: async (_, input) => {
      const v = find(input.vulnerabilityId);

      if (v === undefined)
        return { ok: false, error: { code: "NotFound", message: "No such vulnerability" } };

      return change(patchVulnerability(v, { status: "open", dismissal: null }));
    },
  };
};
