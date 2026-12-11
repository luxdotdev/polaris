/**
 * What New session shows before its first send (18-3, ADR 0145): the sky, the model chip and
 * whether Send can start, decided in one place from the Host, the Harness check and the start.
 */
import type { HarnessKind } from "@polaris/protocol";
import { Data } from "effect";
import type { HarnessOption, NotReadyHarness } from "./harness.ts";
import type { HarnessLoad } from "./useHarnessChoice.ts";

export type StartView = Data.TaggedEnum<{
  /** No Workspace on any Host. */
  NoWorkspace: Record<never, never>;
  /** The chosen Host isn't connected: nothing is asked until it is. */
  HostAway: { readonly hostName: string };
  /** Asking this Host for its Harnesses. */
  Checking: Record<never, never>;
  /** The check itself failed; Check again asks once more. */
  CheckFailed: { readonly hostName: string; readonly message: string };
  /** The Host answered and no Harness is ready: the setup panel (MX-AR). */
  NotReady: { readonly hostName: string; readonly harnesses: ReadonlyArray<NotReadyHarness> };
  Ready: { readonly harness: HarnessKind };
  /** The start is in flight: nothing that changes it stays live. */
  Starting: Record<never, never>;
}>;

export const StartView = Data.taggedEnum<StartView>();

export interface StartInput {
  readonly host: {
    readonly hostId: string;
    readonly hostName: string;
    readonly connected: boolean;
  } | null;
  readonly load: HarnessLoad;
  /** The Host `load` answers for; another Host's answer is never this one's. */
  readonly loadedFor: string | null;
  readonly harness: HarnessKind | null;
  readonly busy: boolean;
}

export const startViewOf = (input: StartInput): StartView => {
  const { host, load, harness } = input;

  if (host === null) return StartView.NoWorkspace();

  if (input.busy) return StartView.Starting();

  if (!host.connected) return StartView.HostAway({ hostName: host.hostName });

  if (input.loadedFor !== host.hostId || load.kind === "loading") return StartView.Checking();

  if (load.kind === "failed")
    return StartView.CheckFailed({ hostName: host.hostName, message: load.message });

  return harness === null
    ? StartView.NotReady({ hostName: host.hostName, harnesses: load.notReady })
    : StartView.Ready({ harness });
};

/** The chosen Harness's option, only from this Host's own answer: never the previous Host's. */
export const chosenOf = (input: Omit<StartInput, "busy">): HarnessOption | null => {
  const { host, load } = input;

  if (host === null || input.loadedFor !== host.hostId || load.kind !== "loaded") return null;

  return load.options.find((o) => o.kind === input.harness) ?? null;
};
