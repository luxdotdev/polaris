/**
 * The fan-out suggestion's row in the composer's notice strip (ENG-1138): the Constellation
 * mark, what the Turn did, "Plan constellation" and a close.
 */
import { Button, CloseIcon } from "@polaris/ui";
import type { ReactNode } from "react";
import { fanOutCopy } from "../model/fanout.ts";
import { ConstellationMark } from "./glyphs.tsx";

export interface FanOutRowProps {
  readonly subagents: number;
  readonly className: string;
  readonly more: ReactNode;
  readonly onPlan: () => void;
  readonly onDismiss: () => void;
}

export const FanOutRow = ({ subagents, className, more, onPlan, onDismiss }: FanOutRowProps) => {
  const copy = fanOutCopy(subagents);

  return (
    <div className={className} data-testid="notice-fanout">
      <ConstellationMark size={14} className="text-text-subtle" />
      <span className="text-body text-text-strong tabular shrink-0 font-medium">{copy.title}</span>
      <span className="text-caption text-text-subtle min-w-0 truncate">· {copy.detail}</span>
      <span className="flex-1" />
      {more}
      <Button
        variant="secondary"
        size="sm"
        className="shrink-0 rounded-full"
        onClick={onPlan}
        data-testid="fanout-plan"
      >
        {copy.action}
      </Button>
      <button
        type="button"
        aria-label="Close"
        onClick={onDismiss}
        className="text-text-subtle hover:text-text-default hover:bg-fill-hover grid size-6 shrink-0 cursor-default place-items-center rounded-full"
      >
        <CloseIcon size={10} />
      </button>
    </div>
  );
};
