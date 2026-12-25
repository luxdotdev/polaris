/** What linking and unlinking do to the Home cache; RelayProvider only calls these. */
import type { LinkedHosts } from "../../relay/linked.ts";
import type { HomeCache } from "./homeCache.ts";

interface Host {
  readonly hostId: string;
}

const idsOf = (hosts: ReadonlyArray<Host>) => hosts.map(({ hostId }) => hostId);

/**
 * Links `hosts` and resolves with those still linked once it is saved: one unlinked meanwhile must
 * not be connected. What an earlier link left behind goes first, before its revoked mark does.
 */
export const linkFresh = async <H extends Host>(
  cache: HomeCache | null,
  linked: LinkedHosts<H>,
  hosts: ReadonlyArray<H>,
  save: () => Promise<void>
): Promise<ReadonlyArray<H>> => {
  const before = new Set(idsOf(linked.current()));

  await cache?.forget(idsOf(hosts).filter((id) => !before.has(id)));
  await linked.add(hosts, save);
  const after = new Set(idsOf(linked.current()));

  return hosts.filter(({ hostId }) => after.has(hostId));
};

/** At launch, once the linked Hosts are known: deletes what a cut-short unlink or forget left. */
export const sweepUnlinked = <H extends Host>(cache: HomeCache | null, linked: LinkedHosts<H>) =>
  void cache?.sweep(idsOf(linked.current()));
