/**
 * Output's Aside tab (ADR 0125): questions about the session and their answers, streamed live
 * then kept; Stop, Clear, its own composer for follow-ups, and cleared Asides in history.
 * Nothing here reaches the session's conversation unless the user brings it in.
 */
import {
  Button,
  ChevronDownIcon,
  CopyButton,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Kbd,
  Textarea,
} from "@polaris/ui";
import { asideBringInText, type SessionId } from "@polaris/protocol";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from "react";
import { Predicate } from "effect";
import { useCommands } from "../../../shell/hooks.ts";
import type { SessionAside } from "../../../store/sessionAsides.ts";
import { hasCapability, useHost, useSession } from "../hooks.ts";
import { updateDraft, uiKey } from "../state.ts";
import { Markdown } from "../ui/markdown/index.tsx";
import {
  answererNote,
  type AsideEntryView,
  asideView,
  awayText,
  historyTitle,
  refusalText,
} from "./model.ts";
import { AsideComposerView, asideViewOf } from "./view.ts";
import { askAside, type AsideTarget, clearAside, stopAside } from "./requests.ts";
import { patchAsideUi, useAsideUi } from "./state.ts";
import { OutputEmpty } from "../../../shell/OutputEmpty.tsx";

interface EntryProps {
  readonly entry: AsideEntryView;
  readonly sessionHarness: string;
  readonly onBringIn: (entry: AsideEntryView) => void;
}

const EntryFoot = ({ entry, onBringIn }: Omit<EntryProps, "sessionHarness">) => {
  switch (entry.status) {
    case "answering":
      return null;
    case "failed":
      return (
        <span className="text-caption text-failed-text" data-testid="aside-failed">
          Couldn't answer · {entry.error ?? "the harness failed"}
        </span>
      );
    case "stopped":
      return <span className="text-caption text-text-subtle">Stopped</span>;
    case "answered":
      return (
        <>
          <Button variant="ghost" size="xs" onClick={() => onBringIn(entry)}>
            Bring into session
          </Button>
          <CopyButton text={entry.answer} variant="icon" label="Copy answer" />
        </>
      );
  }
};

const Entry = ({ entry, sessionHarness, onBringIn }: EntryProps) => {
  const note = answererNote(entry, sessionHarness);
  const waiting = entry.status === "answering" && entry.answer === "";

  return (
    <li className="flex flex-col gap-2" data-testid="aside-entry" data-status={entry.status}>
      <p className="rounded-card bg-fill-selected text-body text-text-strong py-row-x max-w-[85%] self-end px-3.5 break-words whitespace-pre-wrap">
        {entry.question}
      </p>
      {note === null ? null : <span className="text-caption text-text-subtle">{note}</span>}
      {waiting ? (
        <span className="text-body text-text-subtle">Answering…</span>
      ) : entry.answer === "" ? null : (
        <div className="text-body text-text-default min-w-0 select-text">
          <Markdown text={entry.answer} live={entry.status === "answering"} />
        </div>
      )}
      <div className="flex min-h-6 items-center gap-1.5 empty:hidden">
        <EntryFoot entry={entry} onBringIn={onBringIn} />
      </div>
    </li>
  );
};

/** Keeps the list at its end while it grows, unless the user scrolled up to read. */
const useStickToEnd = (size: number) => {
  const ref = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;

    if (el !== null && stuck.current) el.scrollTop = el.scrollHeight;
  }, [size]);

  const onScroll = () => {
    const el = ref.current;

    if (el !== null) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  return { ref, onScroll };
};

const HistoryMenu = ({
  history,
  onPick,
}: {
  readonly history: ReadonlyArray<SessionAside>;
  readonly onPick: (asideId: string) => void;
}) =>
  history.length === 0 ? null : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" data-testid="aside-history">
          Earlier asides
          <span className="text-text-faint tabular">{history.length}</span>
          <ChevronDownIcon size={10} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-80">
        {history.map((aside) => (
          <DropdownMenuItem key={aside.id} onSelect={() => onPick(aside.id)}>
            <span className="truncate">{historyTitle(aside)}</span>
            <span className="text-caption text-text-subtle tabular shrink-0 pl-3">
              {aside.entries.length}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

interface ComposerProps {
  readonly draft: string;
  readonly view: AsideComposerView;
  /** What the Host says when it answers no Asides. */
  readonly unsupported: string;
  readonly onDraft: (draft: string) => void;
  readonly onAsk: () => void;
  readonly onStop: () => void;
}

const placeholderOf = (view: AsideComposerView, unsupported: string) =>
  AsideComposerView.$match(view, {
    Away: ({ reason }) => reason,
    Answering: () => "Answering · stop it to ask again",
    Unsupported: () => unsupported,
    Asking: () => "Asking…",
    Ready: () => "Ask a follow-up",
  });

const AsideComposer = ({ draft, view, unsupported, onDraft, onAsk, onStop }: ComposerProps) => {
  const ready = Predicate.isTagged(view, "Ready");

  // Stop, held while the Host is away, says an answer may still be streaming there.
  const stop = AsideComposerView.$match(view, {
    Away: ({ answering }) => (answering ? ("held" as const) : null),
    Answering: () => "live" as const,
    Unsupported: () => null,
    Asking: () => null,
    Ready: () => null,
  });

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();

    if (ready) onAsk();
  };

  return (
    <div className="border-hairline bg-surface-raised rounded-card mx-3 mb-3 flex flex-col gap-1.5 border px-3 pt-2 pb-1.5">
      <Textarea
        bare
        aria-label="Ask in the aside"
        placeholder={placeholderOf(view, unsupported)}
        value={draft}
        disabled={Predicate.isTagged(view, "Away") || Predicate.isTagged(view, "Unsupported")}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={onKey}
        className="max-h-40"
        data-testid="aside-composer"
      />
      <div className="flex items-center justify-end gap-1.5">
        {stop === null ? (
          <Button
            variant="secondary"
            size="xs"
            disabled={!ready || draft.trim() === ""}
            onClick={onAsk}
          >
            Ask
            <Kbd variant="plain">↵</Kbd>
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="xs"
            disabled={stop === "held"}
            onClick={onStop}
            data-testid="aside-stop"
          >
            Stop
          </Button>
        )}
      </div>
    </div>
  );
};

const Empty = () => (
  <OutputEmpty
    testId="aside-empty"
    title="Ask about this session"
    fact="Answered from its conversation without interrupting the turn · /btw in the composer"
  />
);

const useAsideTarget = (hostKey: string, sessionId: SessionId) => {
  const host = useHost(hostKey);
  const hostLabel = host?.label ?? "this host";

  return {
    target: { hostKey, sessionId, hostLabel } satisfies AsideTarget,
    away: awayText(host?.status.state ?? "offline", hostLabel),
  };
};

export const AsideOutput = ({
  hostKey,
  sessionId,
}: {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}) => {
  const model = useSession(hostKey, sessionId);
  const key = uiKey(hostKey, sessionId);
  const ui = useAsideUi(key);
  const commands = useCommands();
  const { target, away } = useAsideTarget(hostKey, sessionId);
  const view = asideView(model.asides ?? []);
  const cleared = view.history.find((a) => a.id === ui.viewing) ?? null;

  const shownView = asideViewOf({
    away,
    capable: hasCapability(useHost(hostKey), "session.asides"),
    answering: view.answering !== null,
    asking: ui.asking,
    viewing: ui.viewing === null ? "open" : cleared === null ? "gone" : "cleared",
    refusal: ui.refusal !== null,
  });

  const past = shownView.past ? cleared : null;
  const gone = ui.viewing !== null && cleared === null;

  // A cleared Aside that left history: the store lets go of it too.
  useEffect(() => {
    if (gone) patchAsideUi(key, { viewing: null });
  }, [gone, key]);

  const shown = past ?? view.open;
  const entries = shown?.entries ?? [];
  const last = entries.at(-1);
  const { ref: listRef, onScroll } = useStickToEnd(entries.length + (last?.answer.length ?? 0));
  const sessionHarness = model.session?.harness ?? "";
  const answering = view.answering;

  const bringIn = (entry: AsideEntryView) => {
    const text = asideBringInText(entry);

    updateDraft(hostKey, sessionId, (d) => (d.trim() === "" ? text : `${d.trimEnd()}\n\n${text}`));
    void commands.run("session.focusComposer");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="aside-output">
      <div className="flex h-9 shrink-0 items-center gap-1 px-3">
        {past === null ? (
          <span className="flex-1" />
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={() => patchAsideUi(key, { viewing: null })}>
              Back to aside
            </Button>
            <span className="text-caption text-text-subtle flex-1 truncate">Cleared</span>
          </>
        )}
        <HistoryMenu history={view.history} onPick={(id) => patchAsideUi(key, { viewing: id })} />
        {past === null && view.open !== null ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={away !== null}
            onClick={() => void clearAside(target)}
            data-testid="aside-clear"
          >
            Clear aside
          </Button>
        ) : null}
      </div>
      {entries.length === 0 ? (
        <Empty />
      ) : (
        <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
          <ol className="flex flex-col gap-5 px-4 pt-2 pb-4">
            {entries.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                sessionHarness={sessionHarness}
                onBringIn={bringIn}
              />
            ))}
          </ol>
        </div>
      )}
      {!shownView.refusal ? null : (
        <p
          className="text-caption text-text-subtle px-4 pb-2"
          role="status"
          data-testid="aside-refusal"
        >
          {ui.refusal}
        </p>
      )}
      {past === null ? (
        <AsideComposer
          draft={ui.draft}
          view={shownView.composer}
          unsupported={refusalText({ code: "Unsupported", message: "" }, target.hostLabel)}
          onDraft={(draft) => patchAsideUi(key, { draft, refusal: null })}
          onAsk={() => void askAside(target, ui.draft)}
          onStop={() => {
            if (answering !== null) void stopAside(target, answering.id);
          }}
        />
      ) : null}
    </div>
  );
};
