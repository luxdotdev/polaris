import { type Lesson, type LessonId, RequestId, SHARED_MEMORY_LIMITS } from "@polaris/protocol";
import { SettingsButton, SettingsConfirmRow } from "@polaris/ui";
import { Predicate } from "effect";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { requestTurn } from "../../session/revealTurn.ts";
import { ReadMessage, type Target } from "./ReadMessage.tsx";
import { memoryFailure, useMemoryRead } from "./reads.ts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const formatDate = (value: string) => {
  const time = Date.parse(value);

  return Number.isFinite(time) ? dateFormat.format(time) : value;
};

const Provenance = ({
  hostKey,
  lesson,
  connected,
}: {
  readonly hostKey: string;
  readonly lesson: Lesson;
  readonly connected: boolean;
}) => {
  const { sessionId, turnId } = lesson.sourceTurn;
  const editor = Predicate.isTagged(lesson.updatedBy, "Agent") ? lesson.updatedBy.sessionId : null;
  const source = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session);

  const author = useApp((s) =>
    editor === null ? undefined : s.hostModels[hostKey]?.sessions.get(editor)?.session
  );

  const { selectSession } = useShellActions();

  const open = () => {
    requestTurn({ hostKey, sessionId, turnId });
    selectSession({ hostKey, sessionId });
  };

  return (
    <div className="gap-gap text-caption text-text-subtle flex flex-col items-start wrap-anywhere">
      <p>
        {lesson.id} · {Predicate.isTagged(lesson.scope, "Host") ? "Host-wide" : "Workspace"} ·
        Revision {lesson.revision}
      </p>
      <p>
        Last saved by {editor === null ? "you" : (author?.title ?? "an agent")} ·{" "}
        <time dateTime={lesson.updatedAt}>{formatDate(lesson.updatedAt)}</time>
      </p>
      <p>
        First saved <time dateTime={lesson.createdAt}>{formatDate(lesson.createdAt)}</time>
        {lesson.protection === "user-protected" ? " · Protected by your edit" : ""}
      </p>
      {source === undefined ? (
        <p>Source turn unavailable</p>
      ) : (
        <div className="gap-gap flex flex-wrap items-center">
          <SettingsButton variant="ghost" onClick={open} disabled={!connected}>
            Open source turn
          </SettingsButton>
          <span>{source.title ?? "Agent session"}</span>
        </div>
      )}
    </div>
  );
};

const FIELD = "text-body rounded-row bg-raised-control border border-hairline p-gap w-full";

const LessonEditor = ({
  lesson,
  hostLabel,
  target,
  connected,
  writable,
  reload,
  changed,
  onAccessDenied,
}: {
  readonly lesson: Lesson;
  readonly hostLabel: string;
  readonly target: Target;
  readonly connected: boolean;
  readonly writable: boolean;
  readonly reload: () => void;
  readonly changed: (forgotten: boolean) => void;
  readonly onAccessDenied: () => void;
}) => {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(lesson.title);
  const [body, setBody] = useState(lesson.body);
  const [busy, setBusy] = useState(false);
  const titleField = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const focusPending = useRef(false);

  const [failure, setFailure] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(null);

  const stale =
    failure?.code === "memory.conflict" ||
    failure?.code === "memory.not-found" ||
    failure?.code === "memory.disabled" ||
    failure?.code === "NotConnected";

  const canWrite = writable && !busy && !stale;
  const dirty = title !== lesson.title || body !== lesson.body;
  const valid = title.trim() !== "" && body.trim() !== "";

  useEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;

    const viewButton = stale ? reloadButton.current : editButton.current;

    (editing ? titleField.current : viewButton)?.focus();
  }, [editing, stale]);

  const startEdit = () => {
    focusPending.current = true;
    setEditing(true);
  };

  const reset = () => {
    focusPending.current = true;
    setEditing(false);
    setTitle(lesson.title);
    setBody(lesson.body);

    if (!stale) setFailure(null);
  };

  const mutate = async (kind: "edit" | "forget") => {
    if (!canWrite) return;
    const { hostKey, hostId, epoch } = target;

    const args = {
      hostKey,
      hostId,
      epoch,
      id: lesson.id,
      expectedRevision: lesson.revision,
      requestId: RequestId.make(crypto.randomUUID()),
    };

    setBusy(true);
    setFailure(null);

    try {
      const api = polaris();

      const result =
        kind === "edit"
          ? await api.request("memory.revise", { ...args, title, body })
          : await api.request("memory.forget", args);

      if (result.ok) changed(kind === "forget");
      else if (result.error.code === "UserAccessRequired") onAccessDenied();
      else setFailure({ code: result.error.code, message: memoryFailure(result.error) });
    } catch {
      setFailure({
        code: "NotConnected",
        message: "Couldn’t reach the host. Reload the lesson before trying again.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-panel gap-gap flex min-w-0 flex-col">
      <h3 className="text-label text-text-strong wrap-anywhere">{lesson.title}</h3>
      <Provenance hostKey={target.hostKey} lesson={lesson} connected={connected} />
      {editing && connected ? (
        <form
          className="gap-gap flex flex-col"
          onSubmit={(e) => {
            e.preventDefault();

            if (dirty && valid) void mutate("edit");
          }}
        >
          <label className="text-caption text-text-subtle">
            Title
            <input
              ref={titleField}
              className={FIELD}
              value={title}
              maxLength={SHARED_MEMORY_LIMITS.title}
              onChange={(e) => setTitle(e.currentTarget.value)}
              disabled={busy}
            />
          </label>
          <label className="text-caption text-text-subtle">
            Lesson (Markdown)
            <textarea
              className={FIELD}
              rows={6}
              value={body}
              maxLength={SHARED_MEMORY_LIMITS.body}
              onChange={(e) => setBody(e.currentTarget.value)}
              disabled={busy}
            />
          </label>
          <p className="text-caption text-text-subtle">
            Saving protects this lesson from autonomous changes.
          </p>
          <div className="gap-gap flex flex-wrap">
            <SettingsButton type="submit" disabled={!canWrite || !valid || !dirty}>
              {busy ? "Saving…" : "Save lesson"}
            </SettingsButton>
            <SettingsButton variant="ghost" onClick={reset} disabled={busy}>
              Cancel
            </SettingsButton>
          </div>
        </form>
      ) : (
        <>
          <div className="text-body wrap-anywhere whitespace-pre-wrap select-text">
            {lesson.body}
          </div>
          <SettingsConfirmRow
            key={String(canWrite)}
            title="Manage lesson"
            action="Forget…"
            confirm="Forget lesson"
            consequence={`Remove this lesson from future recall and startup briefs on ${hostLabel}. This can’t be undone and won’t erase prior turns.`}
            {...(canWrite ? {} : { disabledReason: "Changes aren’t available right now." })}
            onConfirm={() => void mutate("forget")}
          >
            <SettingsButton
              ref={editButton}
              variant="ghost"
              disabled={!canWrite}
              onClick={startEdit}
            >
              Edit
            </SettingsButton>
          </SettingsConfirmRow>
        </>
      )}
      {failure !== null && (
        <p role="alert" className="text-caption text-text-subtle">
          {failure.message}
        </p>
      )}
      {stale && connected && (
        <SettingsButton ref={reloadButton} onClick={reload}>
          Reload lesson
        </SettingsButton>
      )}
    </div>
  );
};

export const LessonDetail = ({
  id,
  target,
  hostLabel,
  keyForRead,
  generation,
  connected,
  writable,
  reload,
  refresh,
  changed,
  onAccessDenied,
}: {
  readonly id: LessonId;
  readonly target: Target;
  readonly hostLabel: string;
  readonly keyForRead: string | null;
  readonly generation: number;
  readonly connected: boolean;
  readonly writable: boolean;
  readonly reload: () => void;
  readonly refresh: () => void;
  readonly changed: (forgotten: boolean) => void;
  readonly onAccessDenied: () => void;
}) => {
  const { hostKey, hostId, epoch, workspaceId } = target;

  const load = useCallback(
    () => polaris().request("memory.read", { hostKey, hostId, epoch, workspaceId, id }),
    [hostKey, hostId, epoch, workspaceId, id]
  );

  const { value, last } = useMemoryRead(keyForRead, load, {
    retain: String(generation),
    onAccessDenied,
  });

  return (
    <ReadMessage
      reading={value}
      last={last}
      connected={connected}
      loading="Reading lesson…"
      retry={refresh}
      render={(lesson) => (
        <LessonEditor
          key={lesson.revision}
          lesson={lesson}
          hostLabel={hostLabel}
          target={target}
          connected={connected}
          writable={writable}
          reload={reload}
          changed={changed}
          onAccessDenied={onAccessDenied}
        />
      )}
    />
  );
};
