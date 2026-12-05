import { Button } from "@polaris/ui";
import type { Row } from "../model/conversation.ts";

/** Opens the list while older Turns remain: they load as it comes into view. */
export const Older = ({
  row,
  onRetry,
}: {
  row: Extract<Row, { kind: "older" }>;
  onRetry: () => void;
}) => (
  <div
    className="text-caption text-text-subtle flex h-8 items-center justify-center gap-2"
    data-testid="older-turns"
    data-state={row.state}
  >
    {row.state === "failed" ? (
      <>
        Couldn't load earlier turns
        <Button variant="ghost" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </>
    ) : (
      "Loading earlier turns…"
    )}
  </div>
);
