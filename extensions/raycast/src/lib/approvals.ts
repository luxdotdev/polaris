/** What the commands show of an approval, and the answers they offer for what is on screen. */
import {
  alwaysAllowable,
  type ApprovalDisplay,
  approvalDisplay,
  type ApprovalRequest,
} from "@polaris/sdk";
import { exact, fence, plain, WRAPPED } from "./markdown.ts";

/** Why it can't be approved here, if it can't: a request may not write our own mark for a break. */
const noteOf = ({ text, title, note }: ApprovalDisplay) =>
  note === null && `${title ?? ""}${text}`.includes(WRAPPED)
    ? "This request holds the mark for a wrapped line."
    : note;

/** What a command asks comes before the agent's reason for it, as in the Desktop App. */
const asked = ({ kind }: ApprovalRequest, { text, title }: ApprovalDisplay) => {
  if (title === null) return [exact(text)];

  return kind === "command" ? [exact(text), plain(title)] : [exact(title), exact(text)];
};

/** The request as Markdown: all it says, then why it can't be approved here, if it can't. */
export const approvalMarkdown = (approval: ApprovalRequest): string => {
  const { options } = approval;

  if (approval.kind === "question")
    return [
      `**${plain(approval.title)}**`,
      ...(approval.detail === null ? [] : [fence(approval.detail)]),
      ...(options.length === 0 ? [] : [options.map((option) => `- ${plain(option)}`).join("\n")]),
    ].join("\n\n");
  const display = approvalDisplay(approval);
  const note = noteOf(display);

  return [
    ...asked(approval, display),
    ...(note === null ? [] : [`⚠ ${plain(`${note} Open it in Polaris to approve.`)}`]),
  ].join("\n\n");
};

/** `show` opens the details, where the request reads whole, before it can be approved. */
export type ApprovalAnswer = "answer" | "show" | "approve" | "deny" | "always";

/**
 * The answers to offer, in order. Approve needs all of the request on screen (V-564): `shown` is
 * whether its details are.
 */
export const approvalAnswers = (
  approval: ApprovalRequest,
  shown: boolean
): ReadonlyArray<ApprovalAnswer> => {
  if (approval.kind === "question") return ["answer"];

  if (noteOf(approvalDisplay(approval)) !== null) return shown ? ["deny"] : ["show", "deny"];

  if (!shown) return ["show", "deny"];

  return alwaysAllowable(approval) ? ["approve", "deny", "always"] : ["approve", "deny"];
};
