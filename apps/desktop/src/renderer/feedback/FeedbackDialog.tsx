/**
 * The Feedback dialog (DESIGN.md, Feedback; Paper F2): one textarea, two choices, a live
 * "What's sent" and Send. A failed send keeps the text and says why; nothing is queued.
 */
import { FEEDBACK_TEXT_MAX_LENGTH } from "@polaris/feedback/constants";
import type { FeedbackView } from "@polaris/feedback/schema";
import { Button, DisclosureChevron, Kbd } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { modKey, shortcutLabel } from "../../shared/chord.ts";
import {
  FEEDBACK_ACCOUNT_CHANGED,
  type FeedbackContextView,
  type FeedbackDraft,
  type FeedbackDraftSender,
  previewSource,
  whatsSent,
} from "../../shared/feedbackContract.ts";
import { hasBridge, polaris } from "../features/bridge.ts";
import { sentToast } from "./sent.tsx";
import {
  setAnonymous,
  setFeedbackText,
  setIncludeDiagnostics,
  feedbackStore,
  submitFeedback,
  useFeedback,
} from "./store.ts";

export { sentMessage } from "./sent.tsx";

type Phase =
  | { readonly kind: "editing" }
  | { readonly kind: "sending" }
  | { readonly kind: "failed"; readonly reason: string };

const SEND_LABEL: Readonly<Record<Phase["kind"], string>> = {
  editing: "Send",
  sending: "Sending…",
  failed: "Try again",
};

/** The always-sent context and the Account, as main answers them; nothing is sent before it. */
type ContextState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly view: FeedbackContextView }
  | { readonly kind: "failed"; readonly reason: string };

/** The send hint's chord on this platform ("⌘↵", "Ctrl+Enter"). */
export const sendShortcut = () => shortcutLabel("CmdOrCtrl+Enter");

const count = (n: number) => n.toLocaleString("en-US");

const MONO = "font-mono text-[11px] leading-[14px] tabular";

const Choice = ({
  label,
  caption,
  checked,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly caption: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (on: boolean) => void;
}) => {
  const id = useId();

  return (
    <div className="flex gap-2.5 px-1">
      <input
        id={id}
        type="checkbox"
        className="mt-[2px] size-3.5 shrink-0 accent-current"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <label htmlFor={id} className="flex min-w-0 flex-col">
        <span className="text-body text-text-default">{label}</span>
        <span className="text-caption text-text-subtle">{caption}</span>
      </label>
    </div>
  );
};

const WhatsSent = ({
  rows,
}: {
  readonly rows: ReadonlyArray<{ label: string; value: string }>;
}) => {
  const [open, setOpen] = useState(true);

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-caption text-text-subtle hover:text-text-default flex w-fit items-center gap-1.5 pl-1"
      >
        <DisclosureChevron open={open} />
        What's sent
      </button>
      {open && (
        <dl
          aria-label="What's sent"
          className="bg-well grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 rounded-[12px] px-3 py-2.5"
        >
          {rows.map((row) => (
            <div key={row.label} className="contents">
              <dt className={`${MONO} text-text-subtle`}>{row.label}</dt>
              <dd className={`${MONO} text-text-default min-w-0 break-words`}>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
};

const FooterLine = ({ phase, context }: { phase: Phase; context: ContextState }) => {
  if (phase.kind === "failed")
    return (
      <span role="status" className="text-caption text-text-default min-w-0 flex-1">
        Couldn't send: {phase.reason}. Your text is kept.
      </span>
    );

  if (context.kind === "failed")
    return (
      <span role="status" className="text-caption text-text-default min-w-0 flex-1">
        Couldn't check what's sent: {context.reason}. Close and open it again.
      </span>
    );

  return (
    <span className={`${MONO} text-text-subtle flex-1 uppercase`}>
      To the Polaris team · {sendShortcut()} sends
    </span>
  );
};

const Footer = ({
  phase,
  context,
  send,
  ready,
}: {
  phase: Phase;
  context: ContextState;
  send: () => void;
  ready: boolean;
}) => (
  <footer className="border-hairline flex min-h-12 items-center gap-3 border-t py-2 pr-2 pl-4">
    <FooterLine phase={phase} context={context} />
    <Button
      variant="primary"
      className="h-[30px] shrink-0 rounded-full px-3.5"
      disabled={!ready}
      onClick={send}
    >
      {SEND_LABEL[phase.kind]}
    </Button>
  </footer>
);

/** Asks main for the context again whenever `epoch` changes (an Account change refetches it). */
const useContextView = (epoch: number): ContextState => {
  const [answered, setAnswered] = useState<{ epoch: number; state: ContextState } | null>(null);

  useEffect(() => {
    let live = true;

    if (!hasBridge()) return;

    const answer = (state: ContextState) => {
      if (live) setAnswered({ epoch, state });
    };

    polaris()
      .request("feedback.context", {})
      .then(
        (result) =>
          answer(
            result.ok
              ? { kind: "ready", view: result.value }
              : { kind: "failed", reason: result.error.message }
          ),
        () => answer({ kind: "failed", reason: "Polaris didn't answer" })
      );

    return () => {
      live = false;
    };
  }, [epoch]);

  return answered?.epoch === epoch ? answered.state : { kind: "loading" };
};

/** Who the draft says it is sent as: exactly the Account shown, or anonymous when there's none. */
const senderOf = (view: FeedbackContextView, anonymous: boolean): FeedbackDraftSender =>
  anonymous || view.account === null
    ? { kind: "anonymous" }
    : { kind: "account", accountId: view.account.id };

const phaseOf = (sending: boolean, failure: string | null): Phase => {
  if (sending) return { kind: "sending" };

  return failure === null ? { kind: "editing" } : { kind: "failed", reason: failure };
};

export interface FeedbackDialogProps {
  readonly view: FeedbackView;
  readonly onClose: () => void;
}

/** The dialog's body; the title bar's popover places it under the button. */
export const FeedbackDialog = ({ view, onClose }: FeedbackDialogProps): ReactNode => {
  const text = useFeedback((s) => s.text);
  const crashSignature = useFeedback((s) => s.opening.crashSignature);
  const crashOrigin = useFeedback((s) => s.opening.crashOrigin);
  const includeDiagnostics = useFeedback((s) => s.includeDiagnostics);
  const anonymous = useFeedback((s) => s.anonymous);
  const sending = useFeedback((s) => s.pending !== null);
  const failure = useFeedback((s) => s.failure);
  const [epoch, setEpoch] = useState(0);
  const context = useContextView(epoch);
  const phase = phaseOf(sending, failure?.message ?? null);
  const empty = text.trim().length === 0;
  const ready = context.kind === "ready" && !empty && !sending;
  const contextView = context.kind === "ready" ? context.view : null;
  const account = contextView?.account ?? null;

  const chosen = contextView && {
    text,
    view,
    includeDiagnostics,
    sender: senderOf(contextView, anonymous),
  };

  const draft: FeedbackDraft | null =
    chosen === null || crashSignature === undefined
      ? chosen
      : { ...chosen, crashSignature, ...(crashOrigin && { crashOrigin }) };

  const send = async () => {
    if (!ready || draft === null) return;
    await submitFeedback(draft, (d) => polaris().request("feedback.send", d), sentToast);

    if (feedbackStore.getState().failure?.code === FEEDBACK_ACCOUNT_CHANGED) setEpoch((n) => n + 1);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && modKey(event)) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <div className="flex flex-col">
      <header className="flex flex-col gap-0.5 px-4 pt-3.5 pb-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-heading-sm text-text-strong">Send feedback</h2>
          <button type="button" aria-label="Close" onClick={onClose}>
            <Kbd>esc</Kbd>
          </button>
        </div>
        <p className="text-caption text-text-subtle">
          A bug, an idea, something you like or don't. We read every one.
        </p>
      </header>
      <div className="flex flex-col gap-3 px-3 pb-3">
        <div className="bg-well focus-within:ring-starlight relative rounded-[12px] focus-within:ring-2">
          <textarea
            aria-label="Feedback"
            autoFocus
            readOnly={sending}
            maxLength={FEEDBACK_TEXT_MAX_LENGTH}
            value={text}
            onChange={(e) => setFeedbackText(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            className="text-body text-text-default placeholder:text-text-faint block h-[140px] w-full resize-none bg-transparent px-3 pt-2.5 pb-6 outline-none"
          />
          <span
            className={`${MONO} text-text-subtle pointer-events-none absolute right-3 bottom-2`}
          >
            {count(text.length)} / {count(FEEDBACK_TEXT_MAX_LENGTH)}
          </span>
        </div>
        <Choice
          label="Include diagnostics"
          caption="Recent Polaris log lines and crash signatures, with paths, emails and hostnames removed"
          checked={includeDiagnostics}
          disabled={sending}
          onChange={setIncludeDiagnostics}
        />
        {account === null ? (
          contextView !== null && (
            <p className="text-caption text-text-subtle px-1">
              Sent anonymously; sign in to get a reply
            </p>
          )
        ) : (
          <Choice
            label="Send anonymously"
            caption={
              anonymous
                ? "We won't be able to reply"
                : `Otherwise it's sent as ${account.label}, so we can reply`
            }
            checked={anonymous}
            disabled={sending}
            onChange={setAnonymous}
          />
        )}
        {contextView !== null && draft !== null && (
          <WhatsSent rows={whatsSent(previewSource(draft, contextView), account)} />
        )}
      </div>
      <Footer phase={phase} context={context} send={() => void send()} ready={ready} />
    </div>
  );
};
