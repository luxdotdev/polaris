/**
 * The line a finished Turn's work collapses behind (DESIGN.md, Turns in the conversation):
 * "Worked for 2m 14s" with a chevron, on the agent's side. It takes the avatar and the sources
 * pill its Turn's first row would carry, so neither moves as the work opens.
 */
import { Celestial, DisclosureChevron } from "@polaris/ui";
import type { Row } from "../model/conversation.ts";
import type { RowContext } from "./rows.tsx";
import { SourcesPill } from "./sources.tsx";

export const TurnWorkRow = ({
  row,
  ctx,
}: {
  readonly row: Extract<Row, { kind: "work" }>;
  readonly ctx: Pick<RowContext, "harness" | "celestial" | "onSetWorkOpen">;
}) => (
  <div className="flex items-center gap-3">
    <div className="w-6 shrink-0">
      {row.lead && ctx.harness !== null ? (
        <Celestial body={ctx.celestial} harness={ctx.harness} size={24} />
      ) : null}
    </div>
    <button
      type="button"
      aria-expanded={row.open}
      onClick={() => ctx.onSetWorkOpen(row.key, !row.open)}
      className="text-body text-text-subtle hover:text-text-default flex h-6 min-w-0 cursor-default items-center gap-2"
      data-testid="turn-work"
    >
      <span className="tabular truncate">{row.label}</span>
      <DisclosureChevron open={row.open} className="text-text-faint" />
    </button>
    {row.sources === undefined ? null : (
      <div className="ml-auto shrink-0">
        <SourcesPill sources={row.sources} align="end" />
      </div>
    )}
  </div>
);
