/**
 * The comment composer under the selected lines (Paper R6 8NC-0, R8): the range, who it
 * goes to, the text, Suggest change and the linked finding, then Cancel, the send-at-once
 * action and the one that batches ("Add to review ⌘↵" / "Add to feedback ⌘↵").
 */
import {
  Button,
  cn,
  type CssVars,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  harnessHue,
  SeverityGlyph,
  Textarea,
  Tile,
} from "@polaris/ui";
import { useStore } from "zustand";
import { ANNOTATION_INSET, emptySurface, surfaceStore } from "../../review/index.ts";
import {
  addToFeedback,
  addToReview,
  closeComposer,
  commentNow,
  type Done,
  sendNow,
} from "../data/actions.ts";
import { useBatchSend } from "../data/sends.ts";
import { type ComposerState, patchComposer, useComments, useComposer } from "../data/store.ts";
import { pendingCount } from "../model/threads.ts";
import {
  anchorLabel,
  ComposerSend,
  composerButtonsOf,
  composerSendOf,
  sessionPlace,
  suggestionBlock,
} from "../model/composer.ts";
import { Avatar } from "./Avatar.tsx";
import { useSessionHarness, useWorkerFeedback } from "./hooks.ts";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../shared/keymap.ts";

interface Props {
  readonly subjectKey: string;
}

/** A pull request's detail as the composer needs it: GitHub's answer, or still waiting. */
const usePullPhase = (subjectKey: string) =>
  useComments((s) => {
    const pull = s.pulls[subjectKey];

    if (pull?.detail != null) return "ready" as const;

    return pull?.settled === true ? ("failed" as const) : ("loading" as const);
  });

const useFindings = (subjectKey: string) =>
  useStore(surfaceStore, (s) => (s[subjectKey] ?? emptySurface).findings);

/** Who the comment goes to: the GitHub account, or the session's Harness and next Turn. */
const useDestination = (subjectKey: string, kind: "pull" | "session") => {
  const login = useComments((s) => s.pulls[subjectKey]?.detail?.viewerLogin ?? null);
  const session = useComments((s) => s.sessions[subjectKey]);

  const harness = useSessionHarness(subjectKey);
  const worker = useWorkerFeedback(subjectKey);

  if (kind === "pull") {
    return login === null ? null : { text: `as ${login}`, mark: <Avatar name={login} /> };
  }

  if (session === undefined) return null;

  const mark =
    harness === null ? null : <Tile hue={harness} size={20} style={{ width: 14, height: 14 }} />;

  // A worker's feedback goes through its Constellation (C4): "Goes to B1 as a send-back".
  if (worker !== null) return { text: `Goes to ${worker.taskId} as ${worker.how}`, mark };

  return {
    text: `Goes to ${harness === null ? "the session" : harnessHue(harness).name} with turn ${session.nextTurn}`,
    mark:
      harness === null ? null : <Tile hue={harness} size={20} style={{ width: 14, height: 14 }} />,
  };
};

/** A finding chip in a 6% wash of its Severity; the glyph carries the colour (Paper R8). */
const washOf = (severity: string): CssVars => ({
  "--severity-wash": `color-mix(in oklab, var(--color-severity-${severity}) 6%, transparent)`,
});

const FindingLink = ({ subjectKey, composer }: Props & { readonly composer: ComposerState }) => {
  const findings = useFindings(subjectKey);
  const linked = findings.find((f) => f.id === composer.findingId);
  const here = findings.filter((f) => f.path === composer.anchor.path && f.status === "open");
  const choices = here.length > 0 ? here : findings.filter((f) => f.status === "open");

  if (linked !== undefined) {
    return (
      <Button
        size="xs"
        variant="secondary"
        className="text-text-default max-w-56 min-w-0 bg-(--severity-wash) hover:bg-(--severity-wash)"
        style={washOf(linked.severity)}
        title="Unlink this finding"
        onClick={() => patchComposer(subjectKey, { findingId: null })}
      >
        <SeverityGlyph severity={linked.severity} tone="text" />
        <span className="truncate">{linked.title}</span>
      </Button>
    );
  }

  if (choices.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="xs" variant="ghost" className="border-hairline border border-dashed">
          Link a finding
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {choices.map((f) => (
          <DropdownMenuItem
            key={f.id}
            onSelect={() => patchComposer(subjectKey, { findingId: f.id })}
          >
            <SeverityGlyph severity={f.severity} tone="text" />
            <span className="truncate">{f.title}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Paper R6's three-line mark for "Suggest change". */
const SuggestIcon = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 4h10M3 8h6M3 12h8" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const Actions = ({
  subjectKey,
  composer,
  send,
}: Props & { readonly composer: ComposerState; readonly send: ComposerSend }) => {
  const kind = subjectKey.startsWith("pull:") ? "pull" : "session";
  const pending = useComments((s) => pendingCount(s.pulls[subjectKey]?.detail ?? null));
  const buttons = composerButtonsOf(send);
  const run = (action: (key: string) => Promise<Done>) => () => void action(subjectKey);
  const worker = useWorkerFeedback(subjectKey);

  return (
    <div className="border-hairline flex flex-wrap items-center gap-1.5 border-t py-2 pr-2 pl-3">
      <Button
        size="xs"
        variant="secondary"
        className="px-2"
        disabled={composer.anchor.code === "" || composer.busy}
        onClick={() =>
          patchComposer(subjectKey, {
            text: `${composer.text}${composer.text === "" ? "" : "\n"}${suggestionBlock(composer.anchor.code)}`,
          })
        }
      >
        <SuggestIcon />
        Suggest change
      </Button>
      <FindingLink subjectKey={subjectKey} composer={composer} />
      {/* The send actions wrap together, right-aligned, when the card is narrow. */}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          disabled={composer.busy}
          onClick={() => closeComposer(subjectKey)}
        >
          Cancel <span className="text-text-subtle font-regular">esc</span>
        </Button>
        {kind === "session" ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={!buttons.now}
            onClick={run((key) => sendNow(key, worker?.send))}
          >
            {worker === null ? "Send now" : `Send to @${worker.taskId} now`}
          </Button>
        ) : (
          composer.moving === null && (
            <Button
              size="sm"
              variant="secondary"
              disabled={!buttons.now}
              title={
                pending === 0
                  ? "Publish this comment now"
                  : `Publishes your ${pending} pending ${pending === 1 ? "comment" : "comments"} with it`
              }
              onClick={run(commentNow)}
            >
              Comment now
            </Button>
          )
        )}
        <Button
          size="sm"
          variant="primary"
          disabled={!buttons.add}
          data-testid="composer-add"
          onClick={run(kind === "pull" ? addToReview : addToFeedback)}
        >
          {kind === "pull" ? "Add to review" : "Add to feedback"}
          <span className="opacity-60">{shortcutLabel(FIELD_CHORDS.submit)}</span>
        </Button>
      </div>
    </div>
  );
};

export const Composer = ({ subjectKey }: Props) => {
  const composer = useComposer(subjectKey);
  const kind = subjectKey.startsWith("pull:") ? "pull" : "session";
  const destination = useDestination(subjectKey, kind);
  const pull = usePullPhase(subjectKey);
  const batchSending = useBatchSend(subjectKey).value === "pending";

  if (composer === undefined) return null;

  const primary = kind === "pull" ? addToReview : addToFeedback;

  const send = composerSendOf({
    kind,
    pull,
    sending: composer.busy,
    batchSending,
    empty: composer.text.trim() === "",
  });

  const note = ComposerSend.$match(send, {
    Ready: () => null,
    Empty: () => null,
    Sending: () => "Sending…",
    Unavailable: ({ reason }) => reason,
    Held: ({ reason }) => reason,
  });

  return (
    <div
      className={cn("flex pt-2 pb-2.5 font-sans", ANNOTATION_INSET)}
      data-testid="comment-composer"
    >
      <div
        className={cn(
          "rounded-row bg-surface-raised border-hairline flex min-w-0 flex-1 flex-col border",
          "shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-starlight)_40%,transparent),0_2px_8px_#0000000F]"
        )}
      >
        <div className="gap-gap flex items-center px-3 pt-2.5">
          <span className="text-text-subtle font-mono text-[11px] leading-4">
            {kind === "pull" ? anchorLabel(composer.anchor) : sessionPlace(composer.anchor)}
            {composer.moving === null ? "" : " · replaces your draft"}
          </span>
          <span className="flex-1" />
          {note !== null ? (
            <span data-testid="composer-note" className="text-caption text-text-subtle">
              {note}
            </span>
          ) : (
            destination !== null && (
              <span className="text-caption text-text-subtle gap-gap flex items-center">
                {destination.mark}
                {destination.text}
              </span>
            )
          )}
        </div>
        <div className="pt-gap px-3 pb-3">
          <Textarea
            bare
            autoFocus
            rows={2}
            aria-label="Comment"
            data-testid="composer-text"
            className="max-h-72 min-h-10"
            placeholder={kind === "pull" ? "Leave a comment" : "Tell the agent what to change"}
            value={composer.text}
            readOnly={composer.busy}
            onChange={(event) => patchComposer(subjectKey, { text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeComposer(subjectKey);
              } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();

                if (composerButtonsOf(send).add) void primary(subjectKey);
              }
            }}
          />
          {composer.error !== null && (
            <p className="text-caption text-failed-text pt-1">{composer.error}</p>
          )}
        </div>
        <Actions subjectKey={subjectKey} composer={composer} send={send} />
      </div>
    </div>
  );
};
