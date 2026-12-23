/**
 * How a Turn ended (12-1): the usage-limit card, or its line with at most one action. One view
 * decides from the row and the session's limit, so a failed Turn never offers Continue.
 */
import { Button, cn, type Harness, PixelFailedIcon, PixelHandIcon, Tile } from "@polaris/ui";
import { Data } from "effect";
import type { Row } from "../model/conversation.ts";
import { LimitCard, type UsageLimit } from "./LimitCard.tsx";

type EndingRow = Extract<Row, { kind: "ending" }>;

const AVATAR = "w-6 shrink-0";

export interface EndingInput {
  readonly status: EndingRow["status"];
  readonly canContinue: boolean;
  readonly canRetry: boolean;
  /** The session is Limited. */
  readonly limit: UsageLimit | null;
  /** The session is Archived: read-only, so nothing is offered. */
  readonly archived: boolean;
}

export type TurnEnding = Data.TaggedEnum<{
  /** The Limited session's last Turn, interrupted at the limit. */
  Limit: { readonly limit: UsageLimit };
  /** The last Turn, interrupted when Polaris stopped. */
  Continue: Record<never, never>;
  /** The last Turn, failed. */
  Retry: Record<never, never>;
  /** An earlier Turn: how it ended, with no action. */
  Ended: { readonly status: EndingRow["status"] };
}>;

export const TurnEnding = Data.taggedEnum<TurnEnding>();

/** Continue is only for an interrupted Turn and Retry only for a failed one, whatever the flags. */
export const endingOf = ({
  status,
  canContinue,
  canRetry,
  limit,
  archived,
}: EndingInput): TurnEnding => {
  if (archived) return TurnEnding.Ended({ status });

  if (status === "interrupted" && canContinue)
    return limit === null ? TurnEnding.Continue() : TurnEnding.Limit({ limit });

  if (status === "failed" && canRetry) return TurnEnding.Retry();

  return TurnEnding.Ended({ status });
};

interface EndingProps {
  readonly row: EndingRow;
  readonly harness: Harness | null;
  readonly limit: UsageLimit | null;
  readonly archived: boolean;
  readonly onContinue: () => void;
  readonly onRetry: () => void;
}

const Line = ({
  mark,
  text,
  action,
}: {
  readonly mark: "failed" | "needs-you" | null;
  readonly text: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
}) => (
  <div className="flex items-center gap-3" data-testid="turn-ending">
    <div className={cn(AVATAR, "flex justify-center")}>
      {mark === "failed" ? <PixelFailedIcon size={14} className="text-failed" /> : null}
      {mark === "needs-you" ? (
        <Tile hue="needs-you" size={24}>
          <PixelHandIcon size={14} className="text-needs-you" />
        </Tile>
      ) : null}
    </div>
    <p className="text-body text-text-subtle flex-1">{text}</p>
    {action === null ? null : (
      <Button variant="secondary" onClick={action.run}>
        {action.label}
      </Button>
    )}
  </div>
);

export const Ending = ({ row, harness, limit, archived, onContinue, onRetry }: EndingProps) => {
  const view = endingOf({ ...row, limit, archived });
  const failed = `Turn ${row.number} failed`;

  return TurnEnding.$match(view, {
    Limit: ({ limit: limited }) => (
      <LimitCard harness={harness} number={row.number} limit={limited} onContinue={onContinue} />
    ),
    Continue: () => (
      <Line
        mark="needs-you"
        text={`Turn ${row.number} was interrupted when Polaris stopped`}
        action={{ label: "Continue", run: onContinue }}
      />
    ),
    Retry: () => <Line mark="failed" text={failed} action={{ label: "Retry", run: onRetry }} />,
    Ended: ({ status }) =>
      status === "failed" ? (
        <Line mark="failed" text={failed} action={null} />
      ) : (
        <Line mark={null} text={`Turn ${row.number} was interrupted`} action={null} />
      ),
  });
};
