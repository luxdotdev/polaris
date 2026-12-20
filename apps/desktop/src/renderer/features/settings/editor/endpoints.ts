/**
 * Writes of a machine's own model server endpoints (12-12, ADR 0145): one at a time per machine,
 * kept outside the form, so a Remove during an Add never writes a list built before it landed.
 */
import { createActionStore, type ActionSnapshot } from "@polaris/view-state";
import { useSyncExternalStore } from "react";

export const endpointWrites = createActionStore<null, string>({ defect: (cause) => String(cause) });

/** Runs `task` unless a write for `machine` is out; None when it was refused or dropped. */
export const writeEndpoints = (machine: string, task: () => Promise<void>) =>
  endpointWrites.run(machine, () =>
    task().then(
      () => ({ ok: true as const, value: null }),
      (cause: unknown) => ({ ok: false as const, error: String(cause) })
    )
  );

export const useEndpointWrite = (machine: string): ActionSnapshot<null, string> =>
  useSyncExternalStore(endpointWrites.subscribe, () => endpointWrites.get(machine));

/** Tests share the store. */
export const resetEndpointWrites = () => endpointWrites.clear();
