/**
 * The thread composer's button, field and Queue, decided once from the mode, the Turn in flight,
 * the text and the Host (ADR 0145); `Composer` renders it through one `Match`.
 */
import { Data } from "effect";
import { sendDisabled } from "../composer/controlRow.ts";
import type { ComposerMode } from "./composer.ts";

export type SendButtonView = Data.TaggedEnum<{
  /** A Turn works: Stop interrupts it; disabled while the Host is away. */
  Stop: { readonly disabled: boolean };
  Send: { readonly label: string; readonly disabled: boolean };
}>;

export const SendButtonView = Data.taggedEnum<SendButtonView>();

export interface ComposerView {
  readonly button: SendButtonView;
  /** The field takes typing; read-only while the composer is blocked. */
  readonly editable: boolean;
  /** Queue, in the strip's Working row, holds the text for after the Turn. */
  readonly queue: boolean;
}

export interface ComposerViewInput {
  readonly mode: ComposerMode["kind"];
  /** A Turn is in flight (`workingSince`). */
  readonly working: boolean;
  readonly text: "empty" | "filled";
  /** Attachments are still staging. */
  readonly attaching: boolean;
  /** False keeps Send off: a new session with nowhere to start yet. */
  readonly canSend: boolean;
  /** The Host is away (`asOf`): Stop can't reach it. */
  readonly away: boolean;
}

export const composerViewOf = (input: ComposerViewInput): ComposerView => {
  const blocked = input.mode === "blocked";
  const empty = input.text === "empty" || input.attaching || !input.canSend;
  // A blocked field can't be cleared, so its text must not hide Stop.
  const stop = input.working && (input.text === "empty" || blocked);
  const disabled = sendDisabled({ stop, empty, blocked, away: input.away });

  return {
    button: stop
      ? SendButtonView.Stop({ disabled })
      : SendButtonView.Send({
          label: input.mode === "queue" ? "Queue a follow-up" : "Send",
          disabled,
        }),
    editable: !blocked,
    queue: input.mode === "steer" && !empty,
  };
};
