/**
 * What the accept popover shows (01-1, ADR 0145): one view from the plan the panel read and the
 * run kept outside it, so the footer and the steps follow the run even while the plan is read
 * again after a reopen.
 */
import type { AcceptPlan } from "@polaris/protocol";
import { Data, Match } from "effect";
import type { Plain } from "../../../store/plain.ts";
import type { AcceptProgress, AcceptStep } from "./flow.ts";
import type { RunSnapshot, Sent } from "./run.ts";

export type Loaded<A> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: A }
  | { readonly kind: "failed"; readonly message: string };

type Plan = Plain<AcceptPlan>;

export type PanelView = Data.TaggedEnum<{
  Reading: Record<never, never>;
  PlanFailed: { readonly message: string };
  Ready: { readonly plan: Plan };
  /** `plan` is null while a reopened panel reads it again. */
  Running: { readonly step: AcceptStep; readonly plan: Plan | null; readonly sent: Sent };
  RunFailed: {
    readonly step: AcceptStep;
    readonly message: string;
    readonly plan: Plan | null;
    readonly sent: Sent;
  };
  Done: { readonly progress: AcceptProgress };
}>;

export const PanelView = Data.taggedEnum<PanelView>();

const idleView = (plan: Loaded<Plan>): PanelView =>
  Match.value(plan).pipe(
    Match.discriminatorsExhaustive("kind")({
      loading: () => PanelView.Reading(),
      failed: ({ message }) => PanelView.PlanFailed({ message }),
      ready: ({ value }) => PanelView.Ready({ plan: value }),
    })
  );

export const panelViewOf = (plan: Loaded<Plan>, run: RunSnapshot): PanelView => {
  const shown = plan.kind === "ready" ? plan.value : null;
  const { step, sent, message, progress } = run.context;

  if (run.value === "done") return PanelView.Done({ progress });

  // A run that started always has its step and what it sent.
  if (run.value === "idle" || step === null || sent === null) return idleView(plan);

  return Match.value(run.value).pipe(
    Match.when("running", () => PanelView.Running({ step, plan: shown, sent })),
    Match.when("failed", () =>
      PanelView.RunFailed({ step, message: message ?? "", plan: shown, sent })
    ),
    Match.exhaustive
  );
};
