/**
 * Where a Terminal's shell is, from its OSC 133 marks (ADR 0143): no prompt, drawing
 * a prompt, waiting at editable input, or running a command. One pure reducer.
 */

/** A buffer report (OSC 6973): the shell's own editable text and cursor in code points. */
export interface BufferReport {
  readonly text: string;
  readonly cursor: number;
}

/** `Start` is where editable input begins (an xterm marker and column in the runtime). */
export type PromptState<Start> =
  | { readonly kind: "none" }
  | { readonly kind: "prompt" }
  | { readonly kind: "input"; readonly start: Start; readonly report: BufferReport | null }
  | { readonly kind: "running" };

export type PromptEvent<Start> =
  | { readonly kind: "promptStart" }
  | { readonly kind: "inputStart"; readonly start: Start }
  | { readonly kind: "commandStart" }
  | { readonly kind: "commandEnd" }
  | { readonly kind: "report"; readonly report: BufferReport }
  /** The input's start left the buffer (scrollback trimmed, cleared or reset). */
  | { readonly kind: "lost" };

export const initialPromptState: PromptState<never> = { kind: "none" };

export const nextPromptState = <Start>(
  state: PromptState<Start>,
  event: PromptEvent<Start>
): PromptState<Start> => {
  switch (event.kind) {
    case "promptStart":
      return { kind: "prompt" };
    case "inputStart":
      return { kind: "input", start: event.start, report: null };
    case "commandStart":
      return { kind: "running" };
    case "commandEnd":
    case "lost":
      return { kind: "none" };
    case "report":
      return state.kind === "input" ? { ...state, report: event.report } : state;
  }
};
