/**
 * The Suggested Reply in the empty prompt, where the placeholder would be (DESIGN.md,
 * "Suggested Replies in the composer"): the whole reply as ghost text, then a `⇥ Tab` keycap.
 */
import { Kbd } from "@polaris/ui";
import type { OfferedReply } from "../model/suggestion.ts";

/** Said once to screen readers when the reply appears. */
export const replyAnnouncement = (text: string) => `Suggested reply: ${text}. Press Tab to use it.`;

export const SuggestedReplyGhost = ({
  reply,
  onAccept,
}: {
  readonly reply: OfferedReply;
  readonly onAccept: () => void;
}) => (
  <div
    data-testid="suggested-reply"
    className="text-body pointer-events-none min-w-0 break-words whitespace-pre-wrap select-none [grid-area:1/1]"
  >
    <span aria-hidden="true" className="text-text-subtle">
      {reply.text}
    </span>
    <button
      type="button"
      aria-label="Use suggested reply"
      data-testid="suggested-reply-accept"
      className="focus-visible:ring-starlight pointer-events-auto ml-1.5 inline-flex cursor-default rounded-[4px] align-middle outline-none focus-visible:ring-2"
      // The prompt keeps focus, so the caret lands after the inserted text.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onAccept}
    >
      <Kbd className="gap-1 px-1.5">⇥ Tab</Kbd>
    </button>
  </div>
);
