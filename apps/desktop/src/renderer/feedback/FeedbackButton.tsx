/**
 * Send feedback in the title bar (DESIGN.md, Feedback; Paper F1): an icon-only 34px round
 * button on the panel colour, never Starlight. The dialog opens down from it, right edges aligned.
 */
import type { FeedbackView } from "@polaris/feedback/schema";
import {
  ChatIcon,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@polaris/ui";
import { formatChord, parseChord } from "../../shared/chord.ts";
import { bindingOf } from "../../shared/keymap.ts";
import { FeedbackDialog } from "./FeedbackDialog.tsx";
import { closeFeedback, openFeedback, useFeedback } from "./store.ts";

/** The tooltip's chord, from the keymap so it follows a rebinding's default. */
export const feedbackShortcut = () => {
  const key = bindingOf("feedback.open")?.keys[0];

  return key === undefined ? undefined : formatChord(parseChord(key));
};

export const FeedbackButton = ({ view }: { readonly view: FeedbackView }) => {
  const open = useFeedback((s) => s.open);

  return (
    <Popover open={open} onOpenChange={(next) => (next ? openFeedback() : closeFeedback())}>
      <Tooltip>
        <PopoverAnchor asChild>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Send feedback"
              aria-expanded={open}
              onClick={() => (open ? closeFeedback() : openFeedback())}
              className="app-no-drag bg-panel border-hairline text-text-subtle hover:text-text-default flex size-[34px] shrink-0 cursor-default items-center justify-center rounded-full border"
            >
              <ChatIcon size={15} />
            </button>
          </TooltipTrigger>
        </PopoverAnchor>
        <TooltipContent shortcut={feedbackShortcut()}>Send feedback</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" sideOffset={8} className="w-[420px] p-0">
        <FeedbackDialog view={view} onClose={closeFeedback} />
      </PopoverContent>
    </Popover>
  );
};
