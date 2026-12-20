/**
 * Which sheet the constellation screen shows: a star's task (MX-Z), all tasks (MX-X), a claim
 * (MX-AA) or the stats (MX-AB).
 */
import type { ReactNode } from "react";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { taskKey } from "../../duo/kept.ts";
import { starCounts } from "../../starChart/index.ts";
import { ClaimSheet } from "../claim.tsx";
import type { ConstellationSource } from "../model.ts";
import { StatsSheetContent } from "../stats/index.ts";
import type { StatsView } from "../stats/statsView.ts";
import type { Unsent } from "../unsent.ts";
import type { Verdicts } from "../useVerdicts.ts";
import type { StarChartData } from "./stars.ts";

export type OpenSheet =
  | { readonly kind: "task"; readonly taskId: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "claim"; readonly taskId: string }
  | { readonly kind: "stats" }
  | null;

export interface SlotContext {
  readonly sheet: OpenSheet;
  readonly onClose: () => void;
  readonly source: ConstellationSource;
  readonly connection: HostConnection;
  readonly verdicts: Verdicts;
  readonly now: number;
  readonly chart: StarChartData;
  /** The screen's one `constellation.stats` read, shared with the chip and the card. */
  readonly stats: StatsView;
  /** The last claim opened, kept while its sheet closes so it doesn't blank mid-slide. */
  readonly lastClaim: string | null;
  /** Each handed claim's kept choice and answer (`claimChoices`), shared with the rail. */
  readonly choices: ReadonlyMap<string, Unsent>;
  readonly setChoice: (key: string, next: Unsent) => void;
}

/** A task as the chart labels it ("B3"), so the sheets name it as the stars do. */
const labelIn = (chart: StarChartData, taskId: string | null): string | undefined =>
  chart.tasks.find((t) => t.id === taskId)?.label;

/** MX-AA: the claim sheet, from the task sheet's Review claim or the lead's claim notice. */
export const renderClaimSheet = (context: SlotContext): ReactNode => {
  const key =
    context.lastClaim === null
      ? null
      : taskKey(context.connection.hostId, context.source.constellation.id, context.lastClaim);

  return (
    <ClaimSheet
      open={context.sheet?.kind === "claim"}
      onClose={context.onClose}
      taskId={context.lastClaim}
      source={context.source}
      verdicts={context.verdicts}
      now={context.now}
      label={labelIn(context.chart, context.lastClaim)}
      unsent={key === null ? null : (context.choices.get(key) ?? null)}
      onUnsent={(next) => {
        if (key !== null) context.setChoice(key, next);
      }}
    />
  );
};

/** MX-AB: the stats sheet, from the stats chip. */
export const renderStatsSheet = (context: SlotContext): ReactNode => (
  <StatsSheetContent
    open={context.sheet?.kind === "stats"}
    onClose={context.onClose}
    source={context.source}
    connection={context.connection}
    state={context.stats}
    waitingForYou={starCounts(context.chart.tasks).review}
    labelOf={(taskId) => labelIn(context.chart, taskId) ?? taskId}
  />
);
