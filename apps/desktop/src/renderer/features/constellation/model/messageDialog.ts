/**
 * The "Message the lead" dialog (02-2): open on a draft, closed, or dropping a draft its viewer
 * may no longer send. One view, so the dialog and the clean-up can't disagree.
 */
import { Data } from "effect";
import type { MessageDraft } from "../state.ts";

export type MessageDialog = Data.TaggedEnum<{
  Closed: Record<never, never>;
  Open: { readonly draft: MessageDraft };
  /** A draft is set but this viewer may no longer message (an ended Constellation's Navigator). */
  Dropped: Record<never, never>;
}>;

export const MessageDialog = Data.taggedEnum<MessageDialog>();

export const messageDialogOf = (draft: MessageDraft | null, allowed: boolean): MessageDialog => {
  if (draft === null) return MessageDialog.Closed();

  return allowed ? MessageDialog.Open({ draft }) : MessageDialog.Dropped();
};
