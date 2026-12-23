/**
 * What the composer does in each Session State, mirroring the Desktop App's
 * composer (and so the session machine): send a Turn, steer the Turn in
 * flight, queue a follow-up for after it, answer an open question, or nothing.
 */
import {
  type ApprovalRequest,
  ApprovalDecision,
  type Attachment,
  type AttachmentId,
  Command,
  type SessionId,
  type SessionState,
  type TurnStatus,
} from "@polaris/protocol";
import { composerViewOf, SendButtonView } from "./composerView.ts";
import { approvalCommand } from "../home/model/respond.ts";

export type ComposerMode =
  | { readonly kind: "send" }
  /** Send steers the Turn in flight; Queue holds the text for after it. */
  | { readonly kind: "steer" }
  /** A Turn is in flight and can't be steered: Send queues a follow-up. */
  | { readonly kind: "queue" }
  /** `request` may be a Polaris Subagent's, shown in its parent's thread. */
  | { readonly kind: "answer"; readonly request: ApprovalRequest }
  | { readonly kind: "blocked"; readonly reason: string };

export interface ComposerContext {
  readonly state: SessionState;
  readonly lastTurn: TurnStatus | null;
  readonly pendingApprovals: ReadonlyArray<ApprovalRequest>;
  /** The Daemon has `session.steer`. */
  readonly canSteer: boolean;
}

const blocked = (reason: string): ComposerMode => ({ kind: "blocked", reason });

const ANSWER_FIRST = "Answer the request above to go on";

/** A question takes text only. Keep its draft and chips together until the user removes the files. */
const answerNotice = (mode: ComposerMode, staged: boolean) =>
  mode.kind === "answer" && staged ? "Remove the attachments to send a text answer" : null;

/** The first open question, when every open request is a question. */
const openQuestion = (pending: ReadonlyArray<ApprovalRequest>): ApprovalRequest | null =>
  pending.length > 0 && pending.every((r) => r.kind === "question") ? (pending[0] ?? null) : null;

export const composerMode = (ctx: ComposerContext): ComposerMode => {
  if (ctx.state === "archived") return blocked("Unarchive this session to send a turn");

  if (ctx.state === "in-terminal") return blocked("In terminal · take it back to send a turn");
  const question = openQuestion(ctx.pendingApprovals);

  if (question !== null) return { kind: "answer", request: question };

  if (ctx.lastTurn === "working") {
    if (ctx.pendingApprovals.length > 0) return blocked(ANSWER_FIRST);

    return ctx.canSteer ? { kind: "steer" } : { kind: "queue" };
  }

  if (ctx.state === "starting") return blocked("Starting…");

  if (ctx.state === "needs-you" && ctx.pendingApprovals.length > 0) return blocked(ANSWER_FIRST);

  return { kind: "send" };
};

const PLACEHOLDERS = {
  send: "Ask for a change",
  steer: "Steer this turn",
  queue: "Queue a follow-up for after this turn",
  answer: "Or answer in your own words",
} as const;

export const placeholderFor = (mode: ComposerMode): string =>
  mode.kind === "blocked" ? mode.reason : PLACEHOLDERS[mode.kind];

/** While a Turn runs, the text can wait for it as a follow-up. */
export const canQueue = (mode: ComposerMode) => mode.kind === "steer" || mode.kind === "queue";

/**
 * A draft with attachments steers only where the Host and Harness take them
 * (`steersAttachments`); otherwise it waits for the next Turn instead.
 */
export const sendQueues = (
  mode: ComposerMode,
  attachments: ReadonlyArray<AttachmentId>,
  steersAttachments = false
) =>
  mode.kind === "queue" || (mode.kind === "steer" && attachments.length > 0 && !steersAttachments);

/** The command Send makes of the text; null when it queues instead or there's nothing to send. */
export const submitCommand = (
  mode: ComposerMode,
  sessionId: SessionId,
  draft: string,
  attachments: ReadonlyArray<AttachmentId> = [],
  steersAttachments = false
): Command | null => {
  const text = draft.trim();

  if (text === "" || mode.kind === "blocked" || sendQueues(mode, attachments, steersAttachments))
    return null;

  if (answerNotice(mode, attachments.length > 0) !== null) return null;

  if (mode.kind === "steer")
    return Command.cases.Steer.make(
      attachments.length === 0
        ? { sessionId, text }
        : { sessionId, text, attachments: [...attachments] }
    );

  if (mode.kind === "answer")
    return approvalCommand(mode.request, ApprovalDecision.cases.Answer.make({ text }));

  return Command.cases.SendTurn.make({ sessionId, prompt: text, attachments: [...attachments] });
};

/** A follow-up the composer holds until the Turn in flight ends. */
export interface FollowUp {
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
}

/** A held follow-up, sent as a Turn once the one in flight ends. */
export const followUpCommand = (sessionId: SessionId, followUp: FollowUp): Command =>
  Command.cases.SendTurn.make({
    sessionId,
    prompt: followUp.text.trim(),
    attachments: followUp.attachments.map((attachment) => attachment.id),
  });

/**
 * Folded landscape (MR-1c): the composer rests on one line, the celestial, the field and send,
 * and opens to its full rows once the field has focus or holds a draft, an open request, an
 * attachment, a notice (attaching, an error, a draft not saved) or a settled Secret Request's line.
 */
export const composerRests = (input: {
  readonly oneLine: boolean;
  readonly focused: boolean;
  readonly text: string;
  readonly requests: number;
  readonly attachments: number;
  readonly notice: boolean;
  /** A Secret Request just saved, declined or withdrawn: its line shows until the next Turn. */
  readonly settled: boolean;
}): boolean =>
  input.oneLine &&
  !input.focused &&
  input.text.trim() === "" &&
  input.requests === 0 &&
  input.attachments === 0 &&
  !input.notice &&
  !input.settled;

/** The same Send or Stop at rest and open, with a notice for files a text answer can't carry. */
export const sendControl = (input: {
  readonly mode: ComposerMode;
  readonly text: string;
  readonly working: boolean;
  /** Attachments are still on their way, or there is nowhere to start yet. */
  readonly holding: boolean;
  readonly staged?: boolean;
  /** Send needs no text: a fork may start without a prompt. */
  readonly sendsEmpty?: boolean;
  /** The Host is away: Stop can't reach it. */
  readonly away: boolean;
}) => {
  const notice = answerNotice(input.mode, input.staged === true);

  const view = composerViewOf({
    mode: input.mode.kind,
    working: input.working,
    text: input.text.trim() === "" && input.sendsEmpty !== true ? "empty" : "filled",
    attaching: input.holding,
    canSend: notice === null,
    away: input.away,
  });

  return {
    notice,
    editable: view.editable,
    queue: view.queue,
    ...SendButtonView.$match(view.button, {
      Stop: ({ disabled }) => ({ stop: true, disabled, label: "Send" }),
      Send: ({ label, disabled }) => ({ stop: false, disabled, label }),
    }),
  };
};
