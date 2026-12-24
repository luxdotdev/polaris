import { type RefObject, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../../lib/cn";
import { SettingsButton } from "./button";
import { CONFIRM_START, type ConfirmEvent, confirmStep, confirmSynced } from "./confirmMachine";
import { FAINT_FILL, ROW_PAD } from "./tones";

/** Cancel's Starlight ring on any focus, since a click that opens the confirm isn't keyboard focus. */
const HELD_FOCUS =
  "focus:outline-starlight focus:outline-2 focus:outline-offset-2 focus:outline-solid";

export interface SettingsConfirmRowProps {
  readonly title: ReactNode;
  /** Leads the row in both states, e.g. a host's colour square. */
  readonly leading?: ReactNode;
  /** The caption while nothing is asked. */
  readonly caption?: ReactNode;
  /** The row's button that asks ("Revoke"). */
  readonly action: string;
  /**
   * How that button looks before it asks: `danger` (the default, "Remove workspace…"), or
   * `secondary` where the row is routine until confirmed ("Revoke", "Unlink"; SR-07, SR-08).
   */
  readonly actionVariant?: "danger" | "secondary";
  /** The caption while it asks: what goes ("Revoking disconnects it now…"). */
  readonly consequence: ReactNode;
  /** The confirming button, naming its object ("Revoke Even G2"). */
  readonly confirm: string;
  readonly onConfirm: () => void;
  /** Disables the action, with the reason as its caption ("2 agent sessions remain"). */
  readonly disabledReason?: string;
  /** Other row actions beside the danger button ("Unhide"). */
  readonly children?: ReactNode;
  readonly className?: string | undefined;
}

export interface SettingsConfirm {
  readonly asking: boolean;
  /** The button that asks: focus goes back to it after Cancel or esc. */
  readonly trigger: RefObject<HTMLButtonElement | null>;
  /** Cancel: holds focus while it asks. */
  readonly cancel: RefObject<HTMLButtonElement | null>;
  readonly ask: () => void;
  readonly stop: () => void;
  readonly confirm: () => void;
}

/**
 * The confirm's state for a row or card that lays out its own buttons (21-2): one `confirmMachine`
 * per caller, closed by a disabled reason, with focus held and given back as the row does.
 */
export function useSettingsConfirm(disabled: boolean, onConfirm: () => void): SettingsConfirm {
  const [held, setHeld] = useState(() => confirmSynced(CONFIRM_START, disabled));
  // A reason that arrives while it asks closes the confirm in this render, not after an effect.
  const snapshot = confirmSynced(held, disabled);
  const asking = snapshot.value === "asking";
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  if (snapshot !== held) setHeld(snapshot);

  useEffect(() => {
    if (asking) cancel.current?.focus();
    else if (snapshot.context.returnFocus) trigger.current?.focus();
  }, [asking, snapshot.context.returnFocus]);

  const send = (event: ConfirmEvent) => {
    const step = confirmStep(snapshot, event);

    setHeld(step.snapshot);

    if (step.confirmed) onConfirm();
  };

  return {
    asking,
    trigger,
    cancel,
    ask: () => send({ type: "ask" }),
    stop: () => send({ type: "cancel" }),
    confirm: () => send({ type: "confirm" }),
  };
}

/**
 * A destructive action confirmed in place, never a modal (SR-Kit 05): the row takes a faint
 * failed tint, its caption becomes the consequence, Cancel holds focus, esc cancels.
 */
export function SettingsConfirmRow({
  title,
  leading,
  caption,
  action,
  actionVariant = "danger",
  consequence,
  confirm,
  onConfirm,
  disabledReason,
  children,
  className,
}: SettingsConfirmRowProps) {
  const {
    asking,
    trigger,
    cancel,
    ask,
    stop,
    confirm: confirmNow,
  } = useSettingsConfirm(disabledReason !== undefined, onConfirm);

  if (!asking)
    return (
      <div
        data-slot="settings-confirm-row"
        className={cn("flex items-center gap-3", ROW_PAD, className)}
      >
        {leading}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body text-text-default truncate">{title}</span>
          {(disabledReason ?? caption) === undefined ? null : (
            <span className="text-caption text-text-subtle truncate">
              {disabledReason ?? caption}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {children}
          <SettingsButton
            ref={trigger}
            variant={actionVariant}
            disabled={disabledReason !== undefined}
            onClick={ask}
          >
            {action}
          </SettingsButton>
        </div>
      </div>
    );

  return (
    <SettingsAskingRow
      title={title}
      leading={leading}
      consequence={consequence}
      confirm={confirm}
      cancelRef={cancel}
      onCancel={stop}
      onConfirm={confirmNow}
      className={className}
    />
  );
}

export interface SettingsAskingRowProps {
  readonly title: ReactNode;
  readonly leading?: ReactNode;
  /** What happens on confirm, and to what. */
  readonly consequence: ReactNode;
  /** The confirming button, naming its object. */
  readonly confirm: string;
  /** `danger` (the default) takes something away; `plain` gives access and takes no failed tint. */
  readonly tone?: "danger" | "plain";
  readonly cancelRef: RefObject<HTMLButtonElement | null>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly className?: string | undefined;
}

/** A row while it asks, for a row with a second action to confirm through `useSettingsConfirm`. */
export function SettingsAskingRow({
  title,
  leading,
  consequence,
  confirm,
  tone = "danger",
  cancelRef,
  onCancel,
  onConfirm,
  className,
}: SettingsAskingRowProps) {
  return (
    <div
      data-slot="settings-confirm-row"
      data-asking=""
      role="group"
      aria-label={confirm}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onCancel();
      }}
      className={cn(
        "flex items-center gap-3",
        tone === "danger" ? "bg-failed-text/4" : FAINT_FILL,
        ROW_PAD,
        className
      )}
    >
      {leading}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body text-text-default">{title}</span>
        <span className="text-caption text-text-default">{consequence}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <SettingsButton ref={cancelRef} variant="ghost" className={HELD_FOCUS} onClick={onCancel}>
          Cancel
        </SettingsButton>
        <SettingsButton variant={tone === "danger" ? "danger" : "secondary"} onClick={onConfirm}>
          {confirm}
        </SettingsButton>
      </div>
    </div>
  );
}
