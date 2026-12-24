/**
 * "Submit review" and its popover (Paper R7 8XC-0): the summary, Comment / Approve /
 * Request changes with their consequences, what goes out with it (each pending comment and
 * the Viewed count), and the account it goes out as. GitHub's pending review is submitted.
 */
import { Button, cn, Popover, PopoverContent, PopoverTrigger, Textarea } from "@polaris/ui";
import { type ComponentType, Fragment, type ReactNode } from "react";
import { useStore } from "zustand";
import type { PullDetailView, ReviewEvent } from "../../../../shared/github.ts";
import {
  emptySurface,
  type ReviewSlotProps,
  subjectKey as keyOf,
  surfaceStore,
  useMergeLeads,
} from "../../review/index.ts";
import { sendDiscard, sendSubmit, stepSubmit, useSubmitFlow } from "../data/submit.ts";
import { Avatar } from "./Avatar.tsx";
import { setSummary, useComments } from "../data/store.ts";
import {
  type OpenRisk,
  pendingCaption,
  pendingComments,
  pendingCount,
  SUBMIT_LABEL,
  type SubmitChoice,
  submitChoices,
  submitProblem,
} from "../model/threads.ts";
import { pullPhaseOf, SubmitView, submitViewOf } from "../model/submitFlow.ts";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../shared/keymap.ts";

const ORDER = ["critical", "high", "medium", "low"] as const;

/** The most severe open finding and how many share its Severity. */
const useOpenRisk = (subjectKey: string): OpenRisk | null => {
  const findings = useStore(surfaceStore, (s) => (s[subjectKey] ?? emptySurface).findings);
  const open = findings.filter((f) => f.status === "open");

  for (const severity of ORDER) {
    const count = open.filter((f) => f.severity === severity).length;

    if (count > 0) return { severity, count };
  }

  return null;
};

const Choice = ({
  choice,
  chosen,
  onChoose,
}: {
  readonly choice: SubmitChoice;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}) => (
  <button
    type="button"
    role="radio"
    aria-checked={chosen}
    disabled={choice.blocked !== null}
    onClick={onChoose}
    data-testid="submit-choice"
    data-event={choice.event}
    className={cn(
      "rounded-control gap-row-x flex cursor-default items-start px-2 py-[7px] text-left",
      chosen ? "bg-fill-selected" : "hover:bg-fill-hover",
      "disabled:opacity-(--opacity-dimmed)"
    )}
  >
    <span
      aria-hidden="true"
      className={cn(
        "mt-0.5 size-3.5 shrink-0 rounded-full border-solid",
        chosen ? "border-text-strong border-[4.5px]" : "border-text-faint border-[1.5px]"
      )}
    />
    <span className="flex flex-col gap-px">
      <span
        className={cn("text-body", chosen ? "text-text-strong font-medium" : "text-text-default")}
      >
        {choice.label}
      </span>
      <span className="text-caption text-text-subtle">{choice.blocked ?? choice.caption}</span>
    </span>
  </button>
);

const GoesOut = ({ detail }: { readonly detail: PullDetailView }) => {
  const pending = pendingComments(detail);
  const viewed = detail.files.filter((f) => f.viewed === "viewed").length;
  const left = detail.files.length - viewed;

  return (
    <div className="border-hairline flex flex-col border-t px-1.5 py-2">
      <span className="text-caption text-text-subtle px-gap pb-1.5">Goes out with it</span>
      {/* One lane for places, as wide as the longest (up to 60%), so nothing truncates early. */}
      <div className="px-gap gap-x-row-x grid grid-cols-[fit-content(60%)_1fr] items-center">
        {pending.map((p) => (
          <Fragment key={p.comment.id}>
            <span className="text-text-subtle flex h-[26px] min-w-[150px] items-center truncate font-mono text-[11px] leading-4">
              {p.place}
            </span>
            <span className="text-caption text-text-default min-w-0 truncate">
              {p.comment.body}
            </span>
          </Fragment>
        ))}
        <span className="text-caption text-text-subtle flex h-[26px] items-center">Viewed</span>
        <span className="text-caption text-text-default">
          {viewed} of {detail.files.length} files{left > 0 ? ` · ${left} not viewed yet` : ""}
        </span>
      </div>
    </div>
  );
};

/** Why the chosen event can't go: its own block from the detail first, then the summary's. */
const sendProblem = (
  choices: ReadonlyArray<SubmitChoice>,
  event: ReviewEvent,
  body: string,
  pending: number
) => choices.find((c) => c.event === event)?.blocked ?? submitProblem(event, body, pending);

const Dialog = ({
  subjectKey,
  detail,
  view,
}: {
  readonly subjectKey: string;
  readonly detail: PullDetailView;
  readonly view: {
    readonly busy: "submitting" | "discarding" | null;
    readonly blocked: string | null;
  };
}) => {
  const risk = useOpenRisk(subjectKey);
  const choices = submitChoices(detail, risk);
  const pending = pendingCount(detail);
  const { event, error } = useSubmitFlow(subjectKey).context;
  const body = useComments((s) => s.summaries[subjectKey] ?? "");
  const setBody = (text: string) => setSummary(subjectKey, text);
  const owner = detail.repo.split("/")[0] ?? detail.repo;

  const submit = () => {
    if (view.blocked === null) void sendSubmit(subjectKey, body);
  };

  return (
    <div className="flex flex-col" data-testid="submit-review">
      <div className="flex flex-col gap-0.5 px-3.5 pt-3.5 pb-2">
        <span className="text-heading-sm text-text-strong font-medium">
          Submit review on #{detail.number}
        </span>
        <span className="text-caption text-text-subtle gap-gap flex items-center">
          {pendingCaption(pending)}
          {pending > 0 && (
            <button
              type="button"
              disabled={view.busy !== null}
              onClick={() => void sendDiscard(subjectKey)}
              className="text-text-subtle hover:text-text-default cursor-default underline-offset-2 hover:underline"
            >
              {view.busy === "discarding" ? "Discarding…" : "Discard them"}
            </button>
          )}
        </span>
      </div>
      <div className="px-3.5 pb-3">
        <Textarea
          autoFocus
          aria-label="Summary"
          placeholder={
            event === "request-changes" ? "Say what needs to change" : "Leave a summary (optional)"
          }
          className="bg-well border-hairline min-h-[72px] rounded-[12px] border px-3 py-2.5"
          value={body}
          readOnly={view.busy !== null}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
      </div>
      <div role="radiogroup" aria-label="Review" className="flex flex-col gap-0.5 px-1.5 pb-2">
        {choices.map((c) => (
          <Choice
            key={c.event}
            choice={c}
            chosen={c.event === event}
            onChoose={() => stepSubmit(subjectKey, { type: "choose", event: c.event })}
          />
        ))}
      </div>
      <GoesOut detail={detail} />
      {error !== null && <p className="text-caption text-failed-text px-3.5 pb-2">{error}</p>}
      <div className="border-hairline bg-surface-sunken gap-gap flex items-center border-t px-3.5 py-2.5">
        <Avatar name={detail.viewerLogin} />
        <span className="text-caption text-text-subtle min-w-0 flex-1">
          As {detail.viewerLogin}, for {owner}
        </span>
        <Button
          variant="primary"
          data-testid="submit-review-send"
          disabled={view.blocked !== null}
          title={view.blocked ?? undefined}
          onClick={submit}
        >
          {SUBMIT_LABEL[event]}{" "}
          <span className="opacity-60">{shortcutLabel(FIELD_CHORDS.submit)}</span>
        </Button>
      </div>
    </div>
  );
};

/** The popover once the pull request can't take a review: why, and nothing to send. */
const Gone = ({ reason }: { readonly reason: string }) => (
  <p className="text-body text-text-subtle px-3.5 py-3" data-testid="submit-review-gone">
    {reason}
  </p>
);

const BUSY = {
  submitting: "Submitting your review…",
  discarding: "Discarding your pending review…",
} as const;

/** A request in flight whose pull request's detail went meanwhile: it stays open until it answers. */
const Busy = ({ busy }: { readonly busy: keyof typeof BUSY }) => (
  <p className="text-body text-text-subtle px-3.5 py-3" data-testid="submit-review-busy">
    {BUSY[busy]}
  </p>
);

/** What may stand before the review form (the risk feature's critical pause); renders `children` to go on. */
export interface SubmitPause {
  readonly subjectKey: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

const NoPause = ({ children }: SubmitPause) => children;

/** The pull request's primary action (DESIGN.md, Review: "Submit review" with the pending count). */
export const SubmitReviewAction = ({
  Pause = NoPause,
  ...props
}: ReviewSlotProps & { readonly Pause?: ComponentType<SubmitPause> }) => {
  const key = keyOf(props.subject);
  const detail = useComments((s) => s.pulls[key]?.detail ?? null);
  const settled = useComments((s) => s.pulls[key]?.settled ?? false);
  const flow = useSubmitFlow(key);
  const body = useComments((s) => s.summaries[key] ?? "");
  const risk = useOpenRisk(key);
  const pending = pendingCount(detail);
  // Merge is the one primary once the viewer is done with the pull request.
  const merging = useMergeLeads(props.subject);

  const view = submitViewOf({
    phase: flow.value,
    pull: pullPhaseOf(detail, settled),
    problem:
      detail === null
        ? null
        : sendProblem(submitChoices(detail, risk), flow.context.event, body, pending),
  });

  const close = () => stepSubmit(key, { type: "close" });

  const content = SubmitView.$match(view, {
    Unavailable: () => null,
    Ready: () => null,
    Gone: ({ reason }) => <Gone reason={reason} />,
    Form: (form) => {
      if (detail !== null)
        return (
          <Pause subjectKey={key} onClose={close}>
            <Dialog subjectKey={key} detail={detail} view={form} />
          </Pause>
        );

      return form.busy === null ? null : <Busy busy={form.busy} />;
    },
  });

  return (
    <Popover
      open={content !== null}
      onOpenChange={(open) => stepSubmit(key, open ? { type: "open" } : { type: "close" })}
    >
      <PopoverTrigger asChild>
        <Button
          variant={merging ? "secondary" : "primary"}
          disabled={SubmitView.$is("Unavailable")(view)}
          title={SubmitView.$is("Unavailable")(view) ? view.reason : undefined}
          data-testid="submit-review-open"
        >
          Submit review
          {pending > 0 && (
            <span className="text-micro flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] bg-[color-mix(in_oklab,currentColor_12%,transparent)] px-[5px] font-medium">
              {pending}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" data-surface="raised" className="w-[400px] overflow-clip p-0">
        {content}
      </PopoverContent>
    </Popover>
  );
};
