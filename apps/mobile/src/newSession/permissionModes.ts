/** The permission mode each Host last started a session in, kept on this phone. */
import type { PermissionMode } from "@polaris/protocol";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import type { HarnessOption } from "./harness.ts";
import {
  type PermissionModes,
  type PermissionOption,
  parsePermissionModes,
  type SheetHost,
} from "./model.ts";
import { permissionControl } from "./permissionChoice.ts";

const KEY = "polaris.newSession.permissionModes";

export interface PermissionModeStore {
  readonly load: () => Promise<string | null>;
  readonly save: (text: string) => Promise<void>;
}

export const securePermissionModeStore: PermissionModeStore = {
  load: () => SecureStore.getItemAsync(KEY),
  save: (text) => SecureStore.setItemAsync(KEY, text),
};

export interface RememberedModes {
  readonly modes: PermissionModes;
  readonly remember: (hostId: string, mode: PermissionMode) => Promise<void>;
}

export const useRememberedModes = (
  store: PermissionModeStore = securePermissionModeStore
): RememberedModes => {
  const [modes, setModes] = useState<PermissionModes>({});

  useEffect(() => {
    void store.load().then((text) => setModes(parsePermissionModes(text)));
  }, [store]);

  const remember = async (hostId: string, mode: PermissionMode) => {
    const next = { ...parsePermissionModes(await store.load()), [hostId]: mode };

    setModes(next);
    await store.save(JSON.stringify(next));
  };

  return { modes, remember };
};

export interface PermissionChoice {
  /** The mode Start sends on the chosen Host. */
  readonly mode: PermissionMode;
  /** The modes the picker offers: the Host's, less those the Harness can't keep. */
  readonly offered: ReadonlyArray<PermissionOption>;
  /** Why the mode isn't the one asked for (the Harness can't keep it); null otherwise. */
  readonly note: string | null;
  readonly pick: (mode: PermissionMode) => void;
  /** Keeps `mode` as the Host's next default, after Start. */
  readonly keep: () => void;
}

/** The new session's mode (ENG-1052), kept for its Host after Start. */
export const usePermissionChoice = (
  host: SheetHost | null,
  harness: Pick<HarnessOption, "name" | "permissionModes"> | null,
  store?: PermissionModeStore
): PermissionChoice => {
  const remembered = useRememberedModes(store);
  // Each Host's pick, for the life of the form: coming back to a Host shows the mode picked there.
  const [picked, setPicked] = useState<PermissionModes>({});

  const choice = permissionControl({
    host,
    harness,
    picked,
    remembered: remembered.modes,
    setPicked,
  });

  return {
    ...choice,
    keep: () => {
      // Best effort: the session has started either way.
      if (host !== null) void remembered.remember(host.hostId, choice.mode).catch(() => undefined);
    },
  };
};
