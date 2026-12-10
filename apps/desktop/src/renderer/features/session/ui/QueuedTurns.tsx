/**
 * A shared session's queue in the composer (Paper SS1; DESIGN.md, Shared Sessions): each queued
 * Turn with its author and prompt, Edit and Cancel for its author or the owner, and a paused
 * queue's "Queue paused · N Turns" with Resume. Nothing queued, nothing shown.
 */
import { Button, Input } from "@polaris/ui";
import { useState } from "react";
import { type ActorViewer, ActorAvatar, turnAuthorLabel } from "../../comments/index.ts";
import { asideQuestion } from "../../composer/index.ts";
import { showFailure } from "../dispatch.ts";
import {
  mayChange,
  pausedLine,
  type QueueView,
  type QueueViewer,
  type SessionQueuedTurn,
} from "../model/queue.ts";

export interface QueuedTurnsProps {
  readonly queue: QueueView;
  readonly viewer: QueueViewer;
  /** Who is reading, for the authors' names. */
  readonly names: ActorViewer;
  readonly onCancel: (turnId: SessionQueuedTurn["id"]) => void;
  /** Sends the edit; false when the gate refused it at the click, so the editor keeps the text. */
  readonly onEdit: (turnId: SessionQueuedTurn["id"], prompt: string) => boolean;
  /** Starts the head of a paused queue; null when the viewer may not send Turns. */
  readonly onResume: (() => void) | null;
  /** Why Resume, Edit and Cancel wait (a Subagent's feed catching up); the rows stay readable. */
  readonly blocked?: string | null;
}

const ROW = "pr-gap flex h-[38px] shrink-0 items-center gap-2 pl-[18px]";

const KICKER = "text-caption text-text-subtle w-[54px] shrink-0";

const Editing = ({
  queued,
  blocked,
  onSave,
  onDone,
}: {
  readonly queued: SessionQueuedTurn;
  /** Why Save waits; the text stays as typed until it can go. */
  readonly blocked: string | null;
  readonly onSave: (prompt: string) => boolean;
  readonly onDone: () => void;
}) => {
  const [text, setText] = useState(queued.prompt);

  const save = () => {
    if (blocked !== null) return;

    // `/btw` is never a Turn: the edit stays open, unsent, with why.
    if (asideQuestion(text) !== null) {
      showFailure(
        "Couldn't edit",
        "A queued turn can't be an aside · ask with /btw in the composer"
      );

      return;
    }

    const changed = text.trim() !== "" && text !== queued.prompt;

    if (!changed || onSave(text)) onDone();
  };

  return (
    <>
      <Input
        autoFocus
        aria-label="Queued turn"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") save();

          if (event.key === "Escape") onDone();
        }}
        className="h-7 min-w-0 flex-1"
      />
      <Button variant="ghost" size="sm" className="rounded-full" onClick={onDone}>
        Cancel
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="rounded-full"
        disabled={blocked !== null}
        title={blocked ?? undefined}
        onClick={save}
      >
        Save
      </Button>
    </>
  );
};

const QueuedRow = ({
  queued,
  first,
  props,
}: {
  readonly queued: SessionQueuedTurn;
  readonly first: boolean;
  readonly props: QueuedTurnsProps;
}) => {
  const [editing, setEditing] = useState(false);
  const changes = mayChange(queued, props.viewer);
  const blocked = props.blocked ?? null;

  return (
    <li className={ROW} data-testid="queued-turn">
      <span className={KICKER} aria-hidden={!first}>
        {first ? "Queued" : ""}
      </span>
      <ActorAvatar actor={queued.actor} size={16} viewer={props.names} />
      <span
        className="text-body text-text-strong shrink-0 font-medium"
        data-testid="queued-turn-author"
      >
        {turnAuthorLabel(queued.actor, props.names)}
      </span>
      {editing ? (
        <Editing
          queued={queued}
          blocked={blocked}
          onSave={(prompt) => props.onEdit(queued.id, prompt)}
          onDone={() => setEditing(false)}
        />
      ) : (
        <>
          <span
            title={queued.prompt}
            className="text-body text-text-subtle min-w-0 flex-1 truncate"
          >
            {queued.prompt}
          </span>
          {changes ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="rounded-full"
                disabled={blocked !== null}
                title={blocked ?? undefined}
                onClick={() => setEditing(true)}
              >
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="rounded-full"
                data-testid="queued-turn-cancel"
                disabled={blocked !== null}
                title={blocked ?? undefined}
                onClick={() => props.onCancel(queued.id)}
              >
                Cancel
              </Button>
            </>
          ) : null}
        </>
      )}
    </li>
  );
};

export const QueuedTurns = (props: QueuedTurnsProps) => {
  const { turns, paused } = props.queue;

  if (turns.length === 0) return null;

  return (
    <div className="border-hairline -mt-px flex flex-col border-y" data-testid="queued-turns">
      {paused ? (
        <div className={ROW} data-testid="queue-paused">
          <span className="text-body text-text-strong shrink-0 font-medium">
            {pausedLine(turns.length)}
          </span>
          <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">
            · the last turn was stopped
          </span>
          {props.onResume === null ? null : (
            <Button
              variant="secondary"
              size="sm"
              className="rounded-full"
              data-testid="queue-resume"
              disabled={(props.blocked ?? null) !== null}
              title={props.blocked ?? undefined}
              onClick={props.onResume}
            >
              Resume
            </Button>
          )}
        </div>
      ) : null}
      <ol className="flex flex-col">
        {turns.map((queued, i) => (
          <QueuedRow key={queued.id} queued={queued} first={i === 0} props={props} />
        ))}
      </ol>
    </div>
  );
};
