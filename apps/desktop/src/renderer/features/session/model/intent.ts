/**
 * What the composer does in each Session State, and the commands it sends.
 * Mirrors the session machine's rules (`apps/daemon/src/engine/session.ts`) so
 * the composer never offers what the Daemon would refuse; a refusal still wins.
 */
import type {
  ApprovalRequest,
  AttachmentId,
  Capability,
  Command,
  PermissionMode,
  RequestId,
  SessionId,
  SessionState,
  TurnId,
  TurnStatus,
} from "@polaris/protocol";
import { Commands, Decisions } from "../../../commands.ts";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../shared/keymap.ts";
import { shellCommandOf } from "../../composer/index.ts";

export type ComposerMode =
  /** A new Turn: `SendTurn`. */
  | { readonly kind: "send" }
  /** Guidance for the Turn in flight: `Steer` (↵); ⌘↵ queues a follow-up instead. */
  | { readonly kind: "steer" }
  /** A Turn is in flight and can't be steered: ↵ queues a follow-up for after it. */
  | { readonly kind: "queue" }
  /** A question is open: the draft answers it in free text (`RespondToApproval` Answer). */
  | { readonly kind: "answer"; readonly requestId: RequestId }
  /** Nothing can be sent now; `reason` says why, as the placeholder. */
  | { readonly kind: "blocked"; readonly reason: string };

export interface ComposerContext {
  readonly state: SessionState;
  readonly lastTurn: TurnStatus | null;
  readonly pendingApprovals: number;
  /** The first open question, when every open request is a question; null otherwise. */
  readonly question: RequestId | null;
  /** The Daemon has `session.steer`. */
  readonly canSteer: boolean;
}

/**
 * The first open question, when every open request is this session's question (else null). A
 * Polaris Subagent's question is answered on its card, which sends it to the Subagent's session.
 */
export const openQuestion = (
  pending: ReadonlyArray<ApprovalRequest>,
  sessionId: SessionId
): RequestId | null =>
  pending.length > 0 &&
  pending.every(
    (r) => r.kind === "question" && r.sessionId === sessionId && r.subagent === undefined
  )
    ? (pending[0]?.id ?? null)
    : null;

const blocked = (reason: string): ComposerMode => ({ kind: "blocked", reason });

const SEND: ComposerMode = { kind: "send" };

/** The composer's mode; the same checks, in the same order, as the machine's `takesTurn`. */
export const composerMode = (ctx: ComposerContext): ComposerMode => {
  if (ctx.state === "archived") return blocked("Unarchive this session to send a turn");

  if (ctx.state === "in-terminal") return blocked("In terminal · take it back to send a turn");

  if (ctx.question !== null) return { kind: "answer", requestId: ctx.question };

  if (ctx.lastTurn === "working") {
    if (ctx.pendingApprovals > 0) return blocked("Answer the request above to go on");

    return ctx.canSteer ? { kind: "steer" } : { kind: "queue" };
  }

  if (ctx.state === "starting") return blocked("Starting…");

  if (ctx.state === "needs-you" && ctx.pendingApprovals > 0)
    return blocked("Answer the request above to go on");

  return SEND;
};

const PLACEHOLDERS: Readonly<Record<Exclude<ComposerMode["kind"], "blocked">, string>> = {
  send: "Ask for a change",
  steer: "Steer this turn · {submit} to queue a follow-up",
  queue: "Queue a follow-up for after this turn",
  answer: "Or answer in your own words",
};

export const placeholderFor = (mode: ComposerMode): string =>
  mode.kind === "blocked"
    ? mode.reason
    : PLACEHOLDERS[mode.kind].replace("{submit}", shortcutLabel(FIELD_CHORDS.submit));

/** ⌘↵ queues a follow-up while a Turn runs (and ↵ does when it can't be steered). */
export const canQueue = (mode: ComposerMode) => mode.kind === "steer" || mode.kind === "queue";

export interface Draft {
  readonly text: string;
  readonly attachments: ReadonlyArray<AttachmentId>;
  /** A shell command (`!…`, shell mode): it runs as its own Turn, between Turns only. */
  readonly shell?: boolean;
}

/** A shell draft's command, or null for `!` alone; attachments stay in the composer. */
const shellCommand = (sessionId: SessionId, draft: Draft): Command | null => {
  const command = shellCommandOf(draft.text);

  return command === null ? null : Commands.RunShellCommand({ sessionId, command });
};

/** The command a submitted draft becomes, or null when there is nothing to send. */
export const submitCommand = (
  mode: ComposerMode,
  sessionId: SessionId,
  draft: Draft
): Command | null => {
  const text = draft.text.trim();

  if (mode.kind === "blocked" || mode.kind === "queue") return null;

  // Mid-Turn a shell command can't steer: the composer queues it for after the Turn.
  if (draft.shell === true) return mode.kind === "send" ? shellCommand(sessionId, draft) : null;

  if (mode.kind === "steer") {
    if (text === "" && draft.attachments.length === 0) return null;

    return draft.attachments.length === 0
      ? Commands.Steer({ sessionId, text })
      : Commands.Steer({ sessionId, text, attachments: draft.attachments });
  }

  if (mode.kind === "answer") {
    if (text === "") return null;

    return Commands.RespondToApproval({
      sessionId,
      requestId: mode.requestId,
      decision: Decisions.Answer({ text }),
    });
  }

  if (text === "" && draft.attachments.length === 0) return null;

  return Commands.SendTurn({ sessionId, prompt: text, attachments: draft.attachments });
};

/** A queued follow-up, sent as the next Turn once the one in flight ends. */
export const queuedCommand = (sessionId: SessionId, draft: Draft): Command | null => {
  if (draft.shell === true) return shellCommand(sessionId, draft);
  const prompt = draft.text.trim();

  if (prompt === "" && draft.attachments.length === 0) return null;

  return Commands.SendTurn({ sessionId, prompt, attachments: draft.attachments });
};

/** The latest Turn as it shows; `id` is null while only the session's Working state is known. */
export interface ShownTurn {
  readonly id: TurnId | null;
  readonly status: TurnStatus;
}

/** Interrupts `turnId` alone: the Host refuses if another Turn is in flight by then (ENG-1685). */
export const interruptTurn = (sessionId: SessionId, turnId: TurnId | null) =>
  Commands.Interrupt(turnId === null ? { sessionId } : { sessionId, turnId });

/** Esc while Working interrupts the Turn on screen; otherwise it does nothing. */
export const interruptCommand = (sessionId: SessionId, shown: ShownTurn | null) =>
  shown?.status === "working" ? interruptTurn(sessionId, shown.id) : null;

export const continueCommand = (sessionId: SessionId) => Commands.Continue({ sessionId });

export const retryCommand = (sessionId: SessionId) => Commands.Retry({ sessionId });

export const resumeAtResetCommand = (sessionId: SessionId, resumeAtReset: boolean) =>
  Commands.SetResumeAtReset({ sessionId, resumeAtReset });

export const renameCommand = (sessionId: SessionId, title: string): Command | null => {
  const trimmed = title.trim();

  return trimmed === "" ? null : Commands.RenameSession({ sessionId, title: trimmed });
};

export const permissionCommand = (sessionId: SessionId, permissionMode: PermissionMode) =>
  Commands.SetPermissionMode({ sessionId, permissionMode });

/** `deleteMergedBranch` from Settings → Sessions; the Daemon never deletes an unmerged branch. */
export const archiveCommand = (sessionId: SessionId, deleteMergedBranch: boolean) =>
  Commands.ArchiveSession({ sessionId, deleteMergedBranch });

export interface ForkInput {
  readonly sessionId: SessionId;
  readonly fromSessionId: SessionId;
  readonly fromTurnId: TurnId;
  readonly harness: string;
  readonly model: string | null;
  readonly effort: string | null;
  readonly serviceTier?: "default" | "priority" | null;
  readonly daybreak?: boolean | undefined;
}

/** An unset Daybreak is left out, so the Fork keeps the parent's (ADR 0147). */
export const forkCommand = ({ daybreak, ...input }: ForkInput) =>
  Commands.ForkSession(daybreak === undefined ? input : { ...input, daybreak });

/** Permission modes as the picker lists them, least trust first. */
export const PERMISSION_MODES: ReadonlyArray<{
  readonly mode: PermissionMode;
  readonly label: string;
  readonly detail: string;
}> = [
  { mode: "plan", label: "Plan", detail: "Reads and plans, asks before editing" },
  { mode: "supervised", label: "Supervised", detail: "Asks before edits and commands" },
  { mode: "auto-edits", label: "Auto-edits", detail: "Edits freely, asks before commands" },
  { mode: "auto", label: "Auto", detail: "Runs freely, asks for risky actions" },
  { mode: "full-access", label: "Full access", detail: "Never asks" },
];

/**
 * The modes a Host offers for a Harness: Plan needs `session.plan-mode`, and only the modes
 * the Harness keeps (`HarnessAvailability.permissionModes`, ENG-1052); all when unknown.
 */
export const permissionModesOn = (
  capabilities: ReadonlyArray<Capability>,
  kept?: ReadonlyArray<PermissionMode>
) =>
  PERMISSION_MODES.filter(
    (p) =>
      (p.mode !== "plan" || capabilities.includes("session.plan-mode")) &&
      (kept === undefined || kept.includes(p.mode))
  );

/** What a Harness can't do, for the note under the composer (rule/glossary-lowercase). */
const CANT: Readonly<Record<PermissionMode, string>> = {
  plan: "can't plan before editing",
  supervised: "can't ask before edits",
  "auto-edits": "can't edit without asking",
  auto: "can't run in auto",
  "full-access": "can't run with full access",
};

export interface StartingMode {
  readonly mode: PermissionMode;
  /** Why it isn't the mode asked for; null when it is. */
  readonly note: string | null;
}

/**
 * The mode a new session starts in: the one asked for when the Harness keeps it; otherwise
 * auto-edits (or the first it keeps) with a note saying why (ENG-1052).
 */
export const startingMode = (input: {
  readonly wanted: PermissionMode;
  readonly offered: ReadonlyArray<{ readonly mode: PermissionMode }>;
  readonly harnessName: string;
}): StartingMode => {
  const offered = input.offered.map((p) => p.mode);
  const [first] = offered;

  if (first === undefined || offered.includes(input.wanted))
    return { mode: input.wanted, note: null };

  return {
    mode: offered.includes("auto-edits") ? "auto-edits" : first,
    note: `${input.harnessName} ${CANT[input.wanted]}`,
  };
};

export const permissionLabel = (mode: PermissionMode): string =>
  PERMISSION_MODES.find((p) => p.mode === mode)?.label ?? mode;
