/**
 * The actions menu for one Agent Session: answers to its oldest pending
 * approval, Interrupt and Continue, fixed replies, and speaking a reply.
 */
import {
  type ApprovalRequest,
  approveLabel,
  attentionRequests,
  type SessionEntry,
  type Turn,
} from "@polaris/sdk";
import { clip, MAX_ROW_BYTES, MAX_ROWS } from "./sessions.ts";

export type TurnStatus = Turn["status"];

export type MenuAction =
  | { readonly kind: "allow"; readonly approval: ApprovalRequest }
  | { readonly kind: "deny"; readonly requestId: string }
  | { readonly kind: "answer"; readonly requestId: string; readonly text: string }
  | { readonly kind: "interrupt" }
  | { readonly kind: "continue" }
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: "speak" };

export interface MenuItem {
  readonly label: string;
  readonly action: MenuAction;
}

export const FIXED_REPLIES = ["Go ahead", "Run the tests", "Summarize where you are"] as const;

/** Computer use is allowed for this session only: an Extension can't always-allow (CU4). */
const COMPUTER_USE = new Set<ApprovalRequest["kind"]>(["app", "headed-input"]);

const approvalItems = (approval: ApprovalRequest, whole: boolean): ReadonlyArray<MenuItem> =>
  approval.kind === "question"
    ? [
        ...approval.options.map((option) => ({
          label: clip(option, MAX_ROW_BYTES),
          action: { kind: "answer", requestId: approval.id, text: option } as const,
        })),
        { label: "Speak an answer", action: { kind: "speak" } },
        { label: "Deny", action: { kind: "deny", requestId: approval.id } },
      ]
    : [
        ...(whole
          ? [
              {
                label: COMPUTER_USE.has(approval.kind) ? "Allow once" : approveLabel(approval),
                action: { kind: "allow", approval } as const,
              },
            ]
          : []),
        { label: "Deny", action: { kind: "deny", requestId: approval.id } },
      ];

const RUNNING = new Set(["starting", "working"]);

/**
 * `lastTurn` is the status of the session's latest Turn, when known. A Turn runs while the
 * session works or waits on an approval; Needs You with nothing pending is an interrupted Turn.
 * `whole` is whether the Session screen showed all the approval asks: only then is it approved here.
 */
export const menuFor = (
  entry: SessionEntry,
  lastTurn: TurnStatus | null,
  whole: boolean
): ReadonlyArray<MenuItem> => {
  const approval = attentionRequests(entry)[0];
  const { state } = entry.session;
  const pending = entry.pendingApprovals.length > 0;
  const running = RUNNING.has(state) || (state === "needs-you" && pending);

  const continuable =
    !running &&
    ((state === "needs-you" && !pending) || state === "limited" || lastTurn === "interrupted");

  const items: ReadonlyArray<MenuItem> = [
    ...(approval === undefined ? [] : approvalItems(approval, whole)),
    ...(running ? [{ label: "Interrupt", action: { kind: "interrupt" } } as const] : []),
    ...(continuable ? [{ label: "Continue", action: { kind: "continue" } } as const] : []),
    ...(running
      ? []
      : [
          ...FIXED_REPLIES.map((text) => ({
            label: `Reply: ${text}`,
            action: { kind: "reply", text } as const,
          })),
          { label: "Speak a reply", action: { kind: "speak" } } as const,
        ]),
  ];

  return items.slice(0, MAX_ROWS);
};

/** What the Session screen says once an action has gone through. */
export const DONE: Record<Exclude<MenuAction["kind"], "speak">, string> = {
  allow: "Approved",
  deny: "Denied",
  answer: "Answered",
  interrupt: "Interrupted",
  continue: "Continued",
  reply: "Sent",
};
