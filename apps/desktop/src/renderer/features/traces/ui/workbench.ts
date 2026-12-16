/**
 * What ⌘5's main panel shows (14-16, ADR 0145): setup, a Profile in its place, or the trace with
 * its Profile, from one decision over setup, the probe, the selection, the Profile's place and
 * the main view, so a hidden trace takes no ⌘L and an unseen span is never added.
 */
import type { TracesSnapshot } from "@polaris/protocol";
import { Data } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import type { Loaded } from "../data/hooks.tsx";
import type { MainView } from "../model/mainView.ts";
import type { SetupState } from "../model/setup.ts";
import type { ProfilePlace } from "./profile/placement.ts";

/** The main slot with no trace open, from the probe every part reads. */
export type NoTraceView = Data.TaggedEnum<{
  Reading: Record<never, never>;
  NoneYet: { readonly self: boolean };
  NotOpen: Record<never, never>;
  Failed: { readonly error: IpcError };
}>;

export const NoTraceView = Data.taggedEnum<NoTraceView>();

export type WorkbenchView = Data.TaggedEnum<{
  Setup: { readonly state: SetupState };
  /** A Profile needs no trace: a whole-command recording takes the setup's place. */
  ProfileOverSetup: Record<never, never>;
  Trace: {
    /** A Profile owns the main area; the trace stays mounted under it but takes no commands. */
    readonly hidden: boolean;
    readonly profile: ProfilePlace | null;
    /** The span panel shows beside Waterfall and Table, never the service map. */
    readonly spanPanel: boolean;
    /** The span ⌘L adds with the trace: only one the user can see selected. */
    readonly span: string | null;
    readonly none: NoTraceView;
  };
}>;

export const WorkbenchView = Data.taggedEnum<WorkbenchView>();

export interface WorkbenchInput {
  /** The checkout's setup state; Self-Traces need none. */
  readonly setup: SetupState | null;
  readonly self: boolean;
  /** The one-trace probe for this scope. */
  readonly probe: Loaded<TracesSnapshot>;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly profile: ProfilePlace | null;
  readonly view: MainView;
}

export const noTraceOf = (probe: Loaded<TracesSnapshot>, self: boolean): NoTraceView => {
  if (probe.status === "loading") return NoTraceView.Reading();

  if (probe.status === "failed") return NoTraceView.Failed({ error: probe.error });

  return probe.value.traces.length === 0 ? NoTraceView.NoneYet({ self }) : NoTraceView.NotOpen();
};

/** States that say nothing of the checkout's traces: reading, a failed read, the Host away. */
const UNKNOWN: ReadonlySet<SetupState["kind"]> = new Set([
  "loading",
  "failed",
  "reconnecting",
  "offline",
  "needsAttention",
]);

/** A trace the sidebar opened outranks a probe that can't say whether the checkout has any. */
const setupShown = (input: WorkbenchInput): SetupState | null => {
  const { setup, traceId } = input;

  if (input.self || setup === null) return null;

  return traceId !== null && UNKNOWN.has(setup.kind) ? null : setup;
};

export const workbenchOf = (input: WorkbenchInput): WorkbenchView => {
  const setup = setupShown(input);

  if (setup !== null)
    return input.profile === null
      ? WorkbenchView.Setup({ state: setup })
      : WorkbenchView.ProfileOverSetup();

  const map = input.view === "map";

  return WorkbenchView.Trace({
    hidden: input.profile === "main",
    profile: input.profile,
    spanPanel: !map,
    span: map ? null : input.spanId,
    none: noTraceOf(input.probe, input.self),
  });
};
