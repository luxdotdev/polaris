/**
 * The inline chat card (DESIGN.md, Editor; Paper E2): the Harness picker chip, the prompt and
 * the selected range; then the footer for its phase. A proposal reads "1 change +2 −1 ·
 * Thought for 4s" with Open as agent session, Reject (esc) and Accept (⌘↵, the one primary).
 */
import type { EditorView } from "@codemirror/view";
import { harnessEntry } from "@polaris/protocol";
import { CheckIcon, cn } from "@polaris/ui";
import type { KeyboardEvent, ReactNode } from "react";
import { acceptCardProposal, closeInlineCard, stopCard, submitCard } from "../actions.ts";
import { HarnessChip } from "../../harness/index.ts";
import { type CardSession, footerOf } from "../model/card.ts";
import { rangeLabel } from "../model/patch.ts";
import { CardView, cardViewOf, isLocked, type ProposedPhase } from "../model/view.ts";
import { patchCard, useCard } from "../store.ts";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../shared/keymap.ts";

export interface CardProps {
  readonly view: EditorView;
  readonly id: number;
  readonly hostKey: string;
  readonly lines: { readonly first: number; readonly last: number };
  /** The editor's card version, or null when it holds no card; a proposal applies only at its own. */
  readonly version: number | null;
  /** Null when the Host can propose; otherwise why not (its Daemon predates `inline.propose`). */
  readonly unsupported: string | null;
  /** Gets the proposal the card shows, or null to start from the editor's current card. */
  readonly onOpenAsSession: (proposal: ProposedPhase | null) => void;
}

const BUTTON =
  "flex h-tree-row shrink-0 cursor-default items-center gap-1.5 rounded-control px-row-x text-body font-medium";

const Hint = ({ children }: { readonly children: ReactNode }) => (
  <span className="text-text-subtle text-[11px] leading-3 font-normal">{children}</span>
);

const Button = ({
  children,
  onClick,
  tone = "quiet",
  testId,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
  readonly tone?: "quiet" | "secondary" | "primary";
  readonly testId?: string;
}) => (
  <button
    type="button"
    onClick={onClick}
    data-testid={testId}
    className={cn(
      BUTTON,
      tone === "quiet" && "text-text-subtle hover:bg-fill-hover hover:text-text-default",
      tone === "secondary" && "bg-fill-selected text-text-default hover:bg-fill-hover",
      tone === "primary" && "bg-text-strong text-bg px-3"
    )}
  >
    {children}
  </button>
);

const FooterRow = ({ children }: { readonly children: ReactNode }) => (
  <div className="border-hairline gap-gap py-gap pr-row-x flex items-center border-t pl-3">
    {children}
  </div>
);

type Phase<K extends CardSession["phase"]["kind"]> = Extract<CardSession["phase"], { kind: K }>;

const Running = ({ id, phase }: { readonly id: number; readonly phase: Phase<"running"> }) => (
  <FooterRow>
    <span className="text-caption text-text-subtle shrink-0">Working…</span>
    <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">
      {phase.text.trim()}
    </span>
    <Button onClick={() => stopCard(id)} tone="secondary" testId="inline-stop">
      Stop <Hint>esc</Hint>
    </Button>
  </FooterRow>
);

const Proposed = (
  props: CardProps & {
    readonly phase: Phase<"proposed">;
    readonly answer: boolean;
  }
) => {
  const { phase, answer } = props;
  const footer = footerOf(phase);

  return (
    <>
      {answer ? (
        <p
          className="border-hairline text-body text-text-default border-t px-3 py-2.5 break-words whitespace-pre-wrap"
          data-testid="inline-answer"
        >
          {phase.patch.summary}
        </p>
      ) : null}
      <FooterRow>
        <CheckIcon size={14} className="text-text-subtle shrink-0" />
        <span className="text-caption text-text-subtle shrink-0" title={phase.patch.summary}>
          {footer.changes}
        </span>
        {answer ? null : (
          <>
            <span className="text-caption text-diff-added-text shrink-0">+{footer.added}</span>
            <span className="text-caption text-diff-removed-text shrink-0">−{footer.removed}</span>
          </>
        )}
        <span className="text-caption text-text-subtle shrink-0" data-testid="inline-thought">
          · {footer.thought}
        </span>
        <span className="flex-1" />
        <Button onClick={() => props.onOpenAsSession(phase)} testId="inline-open-session">
          Open as agent session
        </Button>
        <Button
          onClick={() => closeInlineCard(props.view, props.id)}
          tone="secondary"
          testId="inline-reject"
        >
          {answer ? "Close" : "Reject"} <Hint>esc</Hint>
        </Button>
        {answer ? null : (
          <Button
            onClick={() => acceptCardProposal(props.view, props.id)}
            tone="primary"
            testId="inline-accept"
          >
            Accept{" "}
            <span className="text-text-subtle text-[11px] leading-3 font-normal">
              {shortcutLabel(FIELD_CHORDS.submit)}
            </span>
          </Button>
        )}
      </FooterRow>
    </>
  );
};

const Notice = (props: CardProps & { readonly text: string; readonly retry: boolean }) => (
  <FooterRow>
    <span
      className={cn(
        "text-caption min-w-0 flex-1",
        props.retry ? "text-failed-text" : "text-text-subtle"
      )}
      data-testid="inline-notice"
    >
      {props.text}
    </span>
    {props.retry ? (
      <Button onClick={() => submitCard(props.view, props.id)} tone="secondary">
        Ask again
      </Button>
    ) : null}
    <Button onClick={() => closeInlineCard(props.view, props.id)}>
      Close <Hint>esc</Hint>
    </Button>
  </FooterRow>
);

const Footer = (
  props: CardProps & { readonly session: CardSession; readonly cardView: CardView }
) =>
  CardView.$match(props.cardView, {
    Draft: () => null,
    Unsupported: ({ message }) => <Notice {...props} text={message} retry={false} />,
    Elsewhere: () => <Elsewhere {...props} />,
    Running: ({ phase }) => <Running id={props.id} phase={phase} />,
    Proposed: ({ phase }) => <Proposed {...props} phase={phase} answer={false} />,
    Answer: ({ phase }) => <Proposed {...props} phase={phase} answer />,
    Retry: ({ text }) => <Notice {...props} text={text} retry />,
  });

/** "agy can't edit inline · Open as agy session": the closest it gets (ENG-1159). */
const Elsewhere = (props: CardProps & { readonly session: CardSession }) => {
  const name = harnessEntry(props.session.harness)?.name ?? props.session.harness;

  return (
    <FooterRow>
      <span className="text-caption text-text-subtle min-w-0 flex-1" data-testid="inline-notice">
        {name} doesn't support inline edits.
      </span>
      <Button
        onClick={() => props.onOpenAsSession(null)}
        tone="secondary"
        testId="inline-open-session"
      >
        Open as agent session
      </Button>
    </FooterRow>
  );
};

/** What ↵ (and ⌘↵) does in each view; esc stops a running request and closes otherwise. */
const enterAction = (props: CardProps, view: CardView, meta: boolean) =>
  CardView.$match(view, {
    Draft: () => () => submitCard(props.view, props.id),
    Retry: () => () => submitCard(props.view, props.id),
    Elsewhere: () => () => props.onOpenAsSession(null),
    Proposed: () => (meta ? () => acceptCardProposal(props.view, props.id) : null),
    Unsupported: () => null,
    Running: () => null,
    Answer: () => null,
  });

/** esc rejects, stops or closes; ⌘↵ accepts; ↵ in the prompt asks. Never reaches the editor. */
const onKeys = (props: CardProps, view: CardView) => (event: KeyboardEvent) => {
  let action: (() => void) | null = null;

  if (event.key === "Escape")
    action = CardView.$is("Running")(view)
      ? () => stopCard(props.id)
      : () => closeInlineCard(props.view, props.id);
  else if (event.key === "Enter" && !event.shiftKey)
    action = enterAction(props, view, event.metaKey || event.ctrlKey);

  if (action === null) return;
  action();
  event.preventDefault();
  event.stopPropagation();
};

export const Card = (props: CardProps) => {
  const session = useCard(props.id);

  if (session === undefined) return null;

  const cardView = cardViewOf({
    phase: session.phase,
    harness: session.harness,
    unsupported: props.unsupported,
    version: props.version,
  });

  const locked = isLocked(cardView);

  return (
    <div
      role="dialog"
      aria-label="Edit or ask"
      data-testid="inline-card"
      data-phase={session.phase.kind}
      data-view={cardView._tag}
      onKeyDown={onKeys(props, cardView)}
      className="rounded-card border-hairline bg-surface-raised shadow-float flex w-full max-w-[760px] flex-col border font-sans"
    >
      <div className="gap-row-x py-row-x pl-row-x flex items-center pr-3">
        <HarnessChip
          hostKey={props.hostKey}
          harness={session.harness}
          model={session.model}
          effort={session.effort}
          withoutDaybreak
          disabled={locked}
          onModel={(choice) =>
            patchCard(props.id, () => ({ model: choice.model, effort: choice.effort }))
          }
          harnesses={{
            onPick: ({ kind }) =>
              patchCard(props.id, () => ({ harness: kind, model: null, effort: null })),
            verb: (option) => `Use ${option.name}`,
          }}
        />
        <input
          data-inline-prompt
          data-testid="inline-prompt"
          value={session.prompt}
          readOnly={locked}
          onChange={(event) => patchCard(props.id, () => ({ prompt: event.target.value }))}
          placeholder={`Edit or ask about ${rangeLabel(props.lines.first, props.lines.last)}`}
          aria-label="Prompt"
          className="text-body text-text-strong placeholder:text-text-subtle min-w-0 flex-1 bg-transparent outline-none"
        />
        <span className="text-caption text-text-subtle shrink-0">
          {rangeLabel(props.lines.first, props.lines.last)}
        </span>
      </div>
      <Footer {...props} session={session} cardView={cardView} />
    </div>
  );
};
