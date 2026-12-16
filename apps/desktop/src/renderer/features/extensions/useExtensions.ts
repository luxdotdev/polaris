/**
 * One Host's Pairings for Settings → Extensions: loads them, pairs (the token
 * comes back once, held only until "Done"), and revokes.
 */
import type { Grant, PairingId } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import { Option } from "effect";
import { useCallback, useEffect, useState } from "react";
import type { RequestOutput } from "../../../shared/api.ts";
import { polaris } from "../bridge.ts";
import { showRefusal } from "../session/dispatch.ts";

export type PairingsState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "ready"; readonly pairings: RequestOutput<"extensions.list"> };

export type Paired = RequestOutput<"extensions.pair">;

type Slot = "list" | "pair";

/**
 * `enabled` while the Host is connected; `epoch` names its connection. Each new connection
 * reloads the list, and a list or pair reply sent on an earlier one is dropped (V-331).
 */
export const useExtensions = (hostKey: string, enabled: boolean, epoch: number) => {
  const [state, setState] = useState<PairingsState>({ kind: "loading" });
  const [latest] = useState(createLatest<Slot>);

  const load = useCallback(async () => {
    const answer = await latest.run("list", () =>
      polaris().request("extensions.list", { hostKey })
    );

    if (Option.isNone(answer)) return;

    const result = answer.value;

    setState(
      result.ok
        ? { kind: "ready", pairings: result.value }
        : { kind: "failed", message: result.error.message }
    );
  }, [hostKey, latest]);

  /** Asks for the list again after a failed load. */
  const reload = () => {
    setState({ kind: "loading" });
    void load();
  };

  useEffect(() => {
    latest.clear();

    if (enabled) void load();

    return latest.clear;
  }, [enabled, epoch, load, latest]);

  /** The new Pairing and its pairing string, or null when the Host refused or moved on. */
  const pair = async (name: string, grant: Grant): Promise<Paired | null> => {
    const answer = await latest.run("pair", () =>
      polaris().request("extensions.pair", { hostKey, name, grant })
    );

    if (Option.isNone(answer)) return null;

    const result = answer.value;

    if (!result.ok) {
      showRefusal("Couldn't pair the extension", result.error, hostKey);

      return null;
    }

    const { pairing } = result.value;
    setState((previous) => ({
      kind: "ready",
      pairings: [...(previous.kind === "ready" ? previous.pairings : []), pairing],
    }));

    return result.value;
  };

  const revoke = async (id: PairingId) => {
    const result = await polaris().request("extensions.revoke", { hostKey, id });

    if (!result.ok) {
      showRefusal("Couldn't revoke the pairing", result.error, hostKey);

      return false;
    }

    setState((previous) =>
      previous.kind === "ready"
        ? { kind: "ready", pairings: previous.pairings.filter((pairing) => pairing.id !== id) }
        : previous
    );

    return true;
  };

  return { state, pair, revoke, reload };
};
