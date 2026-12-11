/**
 * What the new-session page's Harness picker shows, from the choice, the fork's source and
 * the Host's availability report (catalog 10-11, ADR 0145).
 */
import { isKnownHarness } from "@polaris/protocol";
import type { Harness } from "@polaris/ui";
import { Data } from "effect";
import { type HarnessOption, noneReady } from "../../harness/index.ts";
import type { HarnessChoice } from "../model/newSession.ts";

export type HarnessView = Data.TaggedEnum<{
  /** No Harness chosen while the first report is out. */
  Checking: Record<never, never>;
  /** No Harness chosen, and the report has none ready. */
  NoneReady: Record<never, never>;
  /** Fork a turn, with no source session yet. */
  ChooseSource: Record<never, never>;
  /** Fork a turn from a session whose Harness this build doesn't know. */
  Unsupported: { readonly kind: string };
  Chosen: {
    readonly harness: Harness;
    /** Ready, or the Host couldn't say: the session may start and the Daemon decides. */
    readonly startable: boolean;
    /** What to set up first, when the Harness choice row doesn't already say it. */
    readonly setup: HarnessOption | null;
  };
}>;

export const HarnessView = Data.taggedEnum<HarnessView>();

export interface HarnessInput {
  readonly choice: HarnessChoice | null;
  /** The forked session's Harness kind; null until a source is chosen. */
  readonly forkHarness: string | null;
  readonly options: ReadonlyArray<HarnessOption>;
  readonly loading: boolean;
}

export const harnessViewOf = ({ choice, forkHarness, options, loading }: HarnessInput) => {
  if (choice === null) return loading ? HarnessView.Checking() : HarnessView.NoneReady();

  if (choice.kind === "fork" && forkHarness === null) return HarnessView.ChooseSource();
  const kind = choice.kind === "harness" ? choice.harness : (forkHarness ?? "");

  if (!isKnownHarness(kind)) return HarnessView.Unsupported({ kind });
  const option = options.find((o) => o.kind === kind);
  // A fork's Harness the report doesn't list may still start, as in ForkDialog.
  const startable = option?.startable ?? choice.kind === "fork";
  // With none ready the choice row's panel already explains every Harness.
  const setup = option !== undefined && !option.startable && !noneReady(options) ? option : null;

  return HarnessView.Chosen({ harness: kind, startable, setup });
};

/** The Harness a start or fork runs on; null while there is none to run. */
export const harnessOfView = (view: HarnessView): Harness | null =>
  HarnessView.$is("Chosen")(view) ? view.harness : null;
