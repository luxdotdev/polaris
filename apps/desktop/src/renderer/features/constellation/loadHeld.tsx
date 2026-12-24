/**
 * Which waiting workers load holds back, read from their Hosts (ENG-1251). Load isn't an event, so
 * it comes with `host.resources.get`, asked again whenever the Host's resources feed moves.
 */
import { loadHeldWaiters } from "@polaris/protocol";
import { RefusableView } from "@polaris/view-state";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useApp } from "../../shell/hooks.ts";
import { slotWaitOf } from "../../store/hostResources.ts";
import { type AppState, hostKeyOf } from "../../store/store.ts";
import { useHostResources } from "../settings/resources.ts";
import { type LoadHeld, NONE_HELD } from "./liveFacts.ts";
import type { ConstellationRecord } from "./model/index.ts";

/** The Hosts where one of its workers waits for a slot, joined so the selector stays stable. */
const waitingHosts = (state: AppState, record: ConstellationRecord): string => {
  const keys = record.constellation.attempts.flatMap((attempt) => {
    const key = attempt.state === "working" ? hostKeyOf(state.hosts, attempt.hostId) : null;
    const resources = key === null ? undefined : state.hostModels[key]?.resources;

    return key !== null && resources !== undefined && slotWaitOf(resources, attempt) !== null
      ? [key]
      : [];
  });

  return [...new Set(keys)].toSorted().join("\n");
};

const Probe = ({
  hostKey,
  onHeld,
}: {
  readonly hostKey: string;
  readonly onHeld: (hostKey: string, held: number) => void;
}) => {
  const { view } = useHostResources(hostKey);
  // A Host away or refusing says nothing about its load now.
  const held = RefusableView.$is("Ready")(view) ? loadHeldWaiters(view.value.workerCap) : 0;

  useEffect(() => {
    onHeld(hostKey, held);

    return () => onHeld(hostKey, 0);
  }, [hostKey, held, onHeld]);

  return null;
};

const withHeld = (map: LoadHeld, hostKey: string, held: number): LoadHeld => {
  if ((map.get(hostKey) ?? 0) === held) return map;

  return held === 0
    ? new Map([...map].filter(([key]) => key !== hostKey))
    : new Map(map).set(hostKey, held);
};

/** What load holds back per Host; render `probes`, which read a Host only while a worker waits there. */
export const useLoadHeld = (record: ConstellationRecord) => {
  const [held, setHeld] = useState(NONE_HELD);
  const joined = useApp((s) => waitingHosts(s, record));

  const onHeld = useCallback(
    (hostKey: string, count: number) => setHeld((map) => withHeld(map, hostKey, count)),
    []
  );

  const probes = useMemo(
    () =>
      joined === ""
        ? null
        : joined.split("\n").map((key) => <Probe key={key} hostKey={key} onHeld={onHeld} />),
    [joined, onHeld]
  );

  return { held, probes };
};
