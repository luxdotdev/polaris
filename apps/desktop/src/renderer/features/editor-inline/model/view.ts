/**
 * What the inline card shows and what its keys do (ADR 0145), decided once from the session's
 * phase, its Harness, the Host's support and the editor's version of the card (finding 04-5).
 */
import type { HarnessKind } from "@polaris/protocol";
import { Data } from "effect";
import { type CardPhase, isAnswer, isInlineHarness } from "./card.ts";

export type ProposedPhase = Extract<CardPhase, { kind: "proposed" }>;

export type CardView = Data.TaggedEnum<{
  /** The prompt; ↵ asks. */
  Draft: Record<never, never>;
  /** The Host's Daemon predates `inline.propose`: nothing to ask. */
  Unsupported: { readonly message: string };
  /** A Harness that can't edit inline: ↵ opens the prompt as its agent session. */
  Elsewhere: Record<never, never>;
  Running: { readonly phase: Extract<CardPhase, { kind: "running" }> };
  /** The diff shows in the editor; ⌘↵ accepts. */
  Proposed: { readonly phase: ProposedPhase };
  /** A proposal with no changes: its summary and Close. */
  Answer: { readonly phase: ProposedPhase };
  /** Failed, stale, or a proposal the buffer moved past: Ask again or ↵ asks. */
  Retry: { readonly text: string };
}>;

export const CardView = Data.taggedEnum<CardView>();

export interface CardInput {
  readonly phase: CardPhase;
  readonly harness: HarnessKind;
  /** Null when the Host can propose. */
  readonly unsupported: string | null;
  /** The editor's card version (`cm/state.ts`), or null when the editor holds no card. */
  readonly version: number | null;
}

const STALE = "The file changed before the edit finished";

const OUTDATED = "The file changed after the proposal arrived";

/** A phase the user can ask again from, with its notice. */
const retryText = (input: CardInput): string | null => {
  const { phase } = input;

  switch (phase.kind) {
    case "failed":
      return phase.message;
    case "stale":
      return STALE;
    case "proposed":
      return isAnswer(phase) || input.version === phase.version ? null : OUTDATED;
    default:
      return null;
  }
};

export const cardViewOf = (input: CardInput): CardView => {
  const { phase } = input;

  if (phase.kind === "running") return CardView.Running({ phase });
  const retry = retryText(input);

  if (phase.kind === "proposed" && retry === null)
    return isAnswer(phase) ? CardView.Answer({ phase }) : CardView.Proposed({ phase });

  if (input.unsupported !== null) return CardView.Unsupported({ message: input.unsupported });

  if (!isInlineHarness(input.harness)) return CardView.Elsewhere();

  return retry === null ? CardView.Draft() : CardView.Retry({ text: retry });
};

/** The Harness chip and the prompt are locked while a request runs or its result shows. */
export const isLocked = (view: CardView): boolean =>
  CardView.$match(view, {
    Draft: () => false,
    Unsupported: () => false,
    Elsewhere: () => false,
    Retry: () => false,
    Running: () => true,
    Proposed: () => true,
    Answer: () => true,
  });
