/**
 * "Publish as description" on the viewer's own pull request (Paper R9 D6Z-0): never
 * automatic, never on someone else's. The popover says what it replaces and previews it.
 */
import {
  Button,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@polaris/ui";
import type { OpenPull } from "../../../../../shared/api.ts";
import { stepPublish, usePublish } from "../data/publish.ts";
import type { PublishEvent } from "../model/publishFlow.ts";
import type { PublishOffer } from "../model/publish.ts";

export interface PublishProps {
  readonly offer: Exclude<PublishOffer, null>;
  readonly pull: Pick<OpenPull, "repo" | "number">;
  readonly pullId: string;
  readonly viewer: string;
  readonly head: string;
  /** The current description: empty, or what it replaces. */
  readonly current: string;
  readonly body: string;
}

export const PublishButton = ({
  offer,
  pull,
  pullId,
  viewer,
  head,
  current,
  body,
}: PublishProps) => {
  const input = { pull, pullId, body, head };
  const flow = usePublish(pull);
  const publishing = flow.value === "publishing";
  const error = flow.value === "confirming" ? flow.context.error : null;
  const label = offer === "publish" ? "Publish as description" : "Republish";
  const step = (event: PublishEvent) => stepPublish(input, event);

  const replaces = current.trim() !== "";

  return (
    <Popover
      open={flow.value !== "closed"}
      onOpenChange={(next) => step({ type: next ? "open" : "close" })}
    >
      <PopoverTrigger asChild>
        <Button size="xs" data-testid="publish-description">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[380px] flex-col gap-2.5"
        data-testid="publish-confirm"
      >
        <PopoverTitle>Publish the walkthrough as the description?</PopoverTitle>
        <PopoverDescription>
          {replaces
            ? `Replaces the description of #${pull.number} on GitHub as ${viewer}.`
            : `Sets the description of #${pull.number} on GitHub as ${viewer}.`}
        </PopoverDescription>
        <pre className="bg-surface-sunken rounded-control text-code-inline text-text-default max-h-28 overflow-hidden px-3 py-2 font-mono whitespace-pre-wrap">
          {body.split("\n").slice(0, 6).join("\n")}
        </pre>
        {error !== null && <p className="text-caption text-failed-text">{error}</p>}
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={publishing}
            onClick={() => step({ type: "close" })}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={publishing}
            onClick={() => step({ type: "publish" })}
          >
            {publishing ? "Publishing…" : offer === "publish" ? "Publish" : "Republish"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};
