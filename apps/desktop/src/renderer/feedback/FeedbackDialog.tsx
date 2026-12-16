/**
 * The Feedback dialog (DESIGN.md, Feedback; Paper F2): one textarea, two choices, a live
 * "What's sent" and Send. A failed send keeps the text and says why; nothing is queued.
 */
import { Predicate } from "effect";
import { FEEDBACK_TEXT_MAX_LENGTH } from "@polaris/feedback/constants";
import type { FeedbackView } from "@polaris/feedback/schema";
import { Button, DisclosureChevron, Kbd, PixelCheckIcon, showToast } from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import {
  type FeedbackContextView,
  type FeedbackDraft,
  type FeedbackSent,
  previewSource,
  whatsSent,
} from "../../shared/feedbackContract.ts";
import { hasBridge, polaris } from "../features/bridge.ts";
import { clearFeedback, setFeedbackText, useFeedback } from "./store.ts";

type Phase =
  | { readonly kind: "editing" }
  | { readonly kind: "sending" }
  | { readonly kind: "failed"; readonly reason: string };

const SEND_LABEL: Readonly<Record<Phase["kind"], string>> = {
  editing: "Send",
  sending: "Sending…",
  failed: "Try again",
};

const count = (n: number) => n.toLocaleString("en-US");

const MONO = "font-mono text-[11px] leading-[14px] tabular";

const Choice = ({
  label,
  caption,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly caption: string;
  readonly checked: boolean;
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

const Footer = ({ phase, send, empty }: { phase: Phase; send: () => void; empty: boolean }) => (
  <footer className="border-hairline flex min-h-12 items-center gap-3 border-t py-2 pr-2 pl-4">
    {phase.kind === "failed" ? (
      <span role="status" className="text-caption text-text-default min-w-0 flex-1">
        Couldn't send: {phase.reason}. Your text is kept.
      </span>
    ) : (
      <span className={`${MONO} text-text-subtle flex-1 uppercase`}>
        To the Polaris team · ⌘↵ sends
      </span>
    )}
    <Button
      variant="primary"
      className="h-[30px] shrink-0 rounded-full px-3.5"
      disabled={empty || phase.kind === "sending"}
      onClick={send}
    >
      {SEND_LABEL[phase.kind]}
    </Button>
  </footer>
);

export const sentMessage = (sent: FeedbackSent): string | undefined => {
  const lines = [
    sent.replyTo === null ? null : `If we need more, we'll write to ${sent.replyTo}.`,
    sent.diagnosticsMissing === null
      ? null
      : `Diagnostics weren't attached: ${sent.diagnosticsMissing}.`,
  ].filter(Predicate.isNotNull);

  return lines.length === 0 ? undefined : lines.join(" ");
};

const sentToast = (sent: FeedbackSent) =>
  showToast({
    source: "starlight",
    icon: <PixelCheckIcon />,
    title: "Feedback sent. Thank you.",
    message: sentMessage(sent),
  });

const useContextView = () => {
  const [view, setView] = useState<FeedbackContextView | null>(null);

  useEffect(() => {
    let live = true;

    if (!hasBridge()) return;
    void polaris()
      .request("feedback.context", {})
      .then((result) => {
        if (live && result.ok) setView(result.value);
      });

    return () => {
      live = false;
    };
  }, []);

  return view;
};

export interface FeedbackDialogProps {
  readonly view: FeedbackView;
  readonly onClose: () => void;
}

/** The dialog's body; the title bar's popover places it under the button. */
export const FeedbackDialog = ({ view, onClose }: FeedbackDialogProps): ReactNode => {
  const text = useFeedback((s) => s.text);
  const crashSignature = useFeedback((s) => s.opening.crashSignature);
  const context = useContextView();
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const empty = text.trim().length === 0;

  const chosen: FeedbackDraft = { text, view, includeDiagnostics, anonymous };
  const draft = crashSignature === undefined ? chosen : { ...chosen, crashSignature };

  const send = async () => {
    if (empty || phase.kind === "sending") return;
    setPhase({ kind: "sending" });
    const result = await polaris().request("feedback.send", draft);

    if (!result.ok) return setPhase({ kind: "failed", reason: result.error.message });
    clearFeedback();
    sentToast(result.value);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void send();
    }
  };

  const account = context?.account ?? null;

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
          caption="Recent logs and crash signatures, with paths removed"
          checked={includeDiagnostics}
          onChange={setIncludeDiagnostics}
        />
        {account === null ? (
          <p className="text-caption text-text-subtle px-1">
            Sent anonymously; sign in to get a reply
          </p>
        ) : (
          <Choice
            label="Send anonymously"
            caption={
              anonymous
                ? "We won't be able to reply"
                : `Otherwise it's sent as ${account.label}, so we can reply`
            }
            checked={anonymous}
            onChange={setAnonymous}
          />
        )}
        {context !== null && <WhatsSent rows={whatsSent(previewSource(draft, context), account)} />}
      </div>
      <Footer phase={phase} send={() => void send()} empty={empty} />
    </div>
  );
};
