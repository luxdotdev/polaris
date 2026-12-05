/**
 * A run of a Navigator's Watch Turns (ADR 0124): one quiet line on the agent's side that opens
 * to the Turns themselves. No Working signal while one runs; the line only says it is checking.
 */
import { DisclosureChevron } from "@polaris/ui";
import type { Row } from "../model/conversation.ts";
import { watchRunLabel } from "../model/watchRuns.ts";

export const WatchRunRow = ({
  row,
  onToggle,
}: {
  readonly row: Extract<Row, { kind: "watch" }>;
  readonly onToggle: (open: boolean) => void;
}) => (
  <button
    type="button"
    onClick={() => onToggle(!row.open)}
    aria-expanded={row.open}
    className="text-caption text-text-subtle hover:text-text flex w-full cursor-default items-center gap-3 text-left"
    data-testid="watch-run"
  >
    <span className="flex w-6 shrink-0 justify-center">
      <DisclosureChevron open={row.open} />
    </span>
    <span className="min-w-0 truncate">{watchRunLabel(row)}</span>
  </button>
);
