/**
 * The Harness a start page opens on and the order its cards take, held from when the Host's
 * sessions and report are both in: agents working on the Host, or a probe that times out under
 * load, never move a choice the user can already see (ENG-1722).
 */
import type { HarnessKind } from "@polaris/protocol";
import { useState } from "react";
import { useApp } from "../../shell/hooks.ts";
import { defaultHarness, type HarnessOption, type LastUsed, lastUsedOf } from "./model/options.ts";

export interface HeldDefault {
  /** Null while nothing on the Host can start a session. */
  readonly harness: HarnessKind | null;
  readonly lastUsed: LastUsed;
}

/** `opensOn` is the Harness the page was left on; another Host settles its own. */
export const useHeldDefault = (
  hostKey: string,
  options: ReadonlyArray<HarnessOption>,
  opensOn: HarnessKind | null = null
): HeldDefault => {
  const sessions = useApp((s) => s.hostModels[hostKey]?.sessions);
  const [held, setHeld] = useState<(HeldDefault & { readonly hostKey: string }) | null>(null);

  if (held?.hostKey === hostKey) return held;

  const lastUsed = lastUsedOf([...(sessions?.values() ?? [])].map(({ session }) => session));
  const next = { hostKey, harness: opensOn ?? defaultHarness(options, lastUsed), lastUsed };

  if (sessions !== undefined && next.harness !== null) setHeld(next);

  return next;
};
