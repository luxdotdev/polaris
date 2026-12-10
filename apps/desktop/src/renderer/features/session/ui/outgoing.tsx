/**
 * The user's own messages after the prompt: a steer where it landed in the
 * Turn, and a steer or queued follow-up still on its way, faded, with what it
 * waits for, or why it didn't land and how to send it again.
 */
import { Button, cn, PixelFailedIcon } from "@polaris/ui";
import type { ReactNode } from "react";
import { SentAttachments } from "../../attachments/index.ts";
import type { Outgoing } from "../model/outbox.ts";
import type { Recallable } from "../model/recall.ts";
import { useSessionUi } from "../state.ts";
import { TAKING_BACK } from "./recallSteer.ts";
import { SentBody, type SentWhere } from "./sentBody.tsx";

const BUBBLE =
  "rounded-card bg-fill-selected text-body text-text-strong py-row-x max-w-[340px] px-3.5 break-words whitespace-pre-wrap";

const Bubble = ({
  text,
  where,
  faded = false,
  above = null,
  children,
  testId,
}: {
  readonly text: string;
  readonly where: SentWhere;
  readonly faded?: boolean;
  /** What the message carries, above it. */
  readonly above?: ReactNode;
  readonly children: ReactNode;
  readonly testId: string;
}) => (
  <div className="flex flex-col items-end gap-1.5" data-testid={testId}>
    {above}
    {text === "" ? null : (
      <p className={cn(BUBBLE, "transition-opacity duration-200 ease-out", faded && "opacity-60")}>
        <SentBody text={text} where={where} />
      </p>
    )}
    <div className="text-caption text-text-subtle flex h-5 max-w-[340px] items-center gap-2">
      {children}
    </div>
  </div>
);

/** A steer the Harness took, in the Turn where it landed. */
export const Steered = ({
  text,
  where,
  above = null,
  time = null,
  caption = "Steered this turn",
}: {
  readonly text: string;
  readonly where: SentWhere;
  /** The attachments it carried. */
  readonly above?: ReactNode;
  readonly time?: ReactNode;
  /** A Subagent's message that started its Turn says "Sent" instead. */
  readonly caption?: string | undefined;
}) => (
  <Bubble text={text} where={where} above={above} testId="steered">
    {caption}
    {time === null ? null : <span aria-hidden="true">·</span>}
    {time}
  </Bubble>
);

export interface OutgoingProps {
  readonly entry: Outgoing;
  /** The session's Host, where its attachments are staged, Harness and directory. */
  readonly where: SentWhere;
  /** A Turn is in flight that takes steers: a failed steer retries as one. */
  readonly canSteer: boolean;
  readonly onRetry: () => void;
  readonly onEdit: () => void;
  /** The message ↑ took into the composer, if any (`../model/recall.ts`). */
  readonly held: Recallable | null;
  /** Why Retry waits (a Subagent's feed catching up); Edit stays, since it sends nothing. */
  readonly retryBlocked?: string | null;
}

/** Said under a follow-up while ↑ holds it in the composer. */
export const EDITING_IN_COMPOSER = "Editing in the composer";

const isHeld = (entry: Outgoing, held: Recallable | null) =>
  held?.kind === "outbox" && held.id === entry.id;

const takingBack = (entry: Outgoing, held: Recallable | null) =>
  held?.kind === "steer" && held.id === entry.id && held.answer === "asking";

/** Said under a failed steer while it goes again as the next Turn. */
export const SENDING_AS_TURN = "Sending as next turn…";

const waitingLabel = (entry: Outgoing, editing: boolean): string => {
  if (entry.asTurn === true) return SENDING_AS_TURN;

  if (entry.kind === "steer") return editing ? TAKING_BACK : "Steering…";

  if (editing) return EDITING_IN_COMPOSER;

  return entry.status === "waiting" ? "Queued for after this turn" : "Sending…";
};

export const OutgoingMessage = ({
  entry,
  where,
  canSteer,
  onRetry,
  onEdit,
  held,
  retryBlocked = null,
}: OutgoingProps) => {
  const above = <SentAttachments hostKey={where.hostKey} attachments={entry.attachments} />;

  const editing =
    entry.kind === "steer"
      ? takingBack(entry, held)
      : entry.status === "waiting" && isHeld(entry, held);

  if (entry.status !== "failed")
    return (
      <Bubble text={entry.text} where={where} faded above={above} testId="outgoing">
        <span data-testid="outgoing-status">{waitingLabel(entry, editing)}</span>
        {entry.status === "waiting" && !editing ? (
          <Button variant="ghost" size="sm" onClick={onEdit}>
            Cancel
          </Button>
        ) : null}
      </Bubble>
    );
  const again = entry.kind === "steer" && !canSteer ? "Send as next turn" : "Retry";

  return (
    <Bubble text={entry.text} where={where} above={above} testId="outgoing-failed">
      <PixelFailedIcon size={12} className="text-failed shrink-0" />
      <span className="min-w-0 truncate" data-testid="outgoing-status">
        {entry.error ?? (entry.kind === "steer" ? "Couldn't steer" : "Couldn't send")}
      </span>
      <Button variant="ghost" size="sm" onClick={onEdit}>
        Edit
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={retryBlocked !== null}
        title={retryBlocked ?? undefined}
        onClick={onRetry}
      >
        {again}
      </Button>
    </Bubble>
  );
};

/** The row's follow-up, reading which message ↑ holds from the session's UI state. */
export const ShownOutgoing = ({
  sessionUiKey,
  ...props
}: Omit<OutgoingProps, "held"> & { readonly sessionUiKey: string }) => (
  <OutgoingMessage {...props} held={useSessionUi(sessionUiKey).recall} />
);
