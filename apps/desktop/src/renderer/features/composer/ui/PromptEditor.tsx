/**
 * The composer's prompt: a Lexical plain-text editor with Skill, Slash
 * Command and file mention chips, the `/` menu and the `@` picker (portalled
 * above the composer). Its own chunk; `./Prompt.tsx` shows a stand-in first.
 */
import type { PolarisAction } from "@polaris/protocol";
import { cn } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createPromptEditor, type EditorHooks } from "../editor/editor.ts";
import type { TypedWord } from "../editor/state.ts";
import {
  type CommandOption,
  type Draft,
  EMPTY_DRAFT,
  insertsChip,
  matchMenu,
} from "../model/commands.ts";
import type { FrecencyTable } from "../model/frecency.ts";
import { AT_DRAFT, type HistoryCursor, stepHistory } from "../model/history.ts";
import type { MentionRow, MentionSearch } from "../model/mentions.ts";
import { type CommandNotice, noticeFor } from "../model/notice.ts";
import type { OfferedReply } from "../model/suggestion.ts";
import { CommandMenu, CommandNoticeCard, CommandsLoadingCard } from "./CommandMenu.tsx";
import { MentionMenu, MentionStatus } from "./MentionMenu.tsx";
import {
  FIRST_ROW,
  type Highlight,
  mentionQueryOf,
  menuViewOf,
  MenuView,
  ownsKeys,
} from "./menuView.ts";
import { replyAnnouncement, SuggestedReplyGhost } from "./SuggestedReply.tsx";
import { type MentionResults, useMentionResults } from "./useMentionPicker.ts";
import { useTypeToFocus } from "./typeToFocus.ts";
import "./composer.css";

export interface PromptEditorProps {
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly autoFocus: boolean;
  /** Each new value focuses the prompt again, the caret after the draft. */
  readonly focusKey?: number | undefined;
  /** Stray typing on the screen (nothing editable focused) goes here (`./typeToFocus.ts`). */
  readonly typeToFocus?: boolean | undefined;
  readonly options: ReadonlyArray<CommandOption>;
  /** The list is still being read from the Host. */
  readonly loading: boolean;
  /** ↵; `queue` is true with ⌘ or Ctrl. */
  readonly onSubmit: (queue: boolean) => void;
  /** esc outside the menu; true when it did something. */
  readonly onEscape: () => boolean;
  readonly takesFiles: boolean;
  /** A command Polaris runs itself was picked. */
  readonly onAction: (action: PolarisAction) => void;
  /** First focus: when to read the Host's commands, so the menu is ready by the first `/`. */
  readonly onFocus?: (() => void) | undefined;
  /** Where the menu draws: a box above the composer's card, which clips its own content. */
  readonly menuSlot: HTMLElement | null;
  /** Said instead of a list when the Host can't list commands; ↵ runs its action. */
  readonly notice: CommandNotice | null;
  /** The user's frecency of picks here: ranks ties, and leads a bare `/`. */
  readonly frecency: FrecencyTable;
  /** A command was picked from the menu (it counts toward frecency). */
  readonly onPicked: (option: CommandOption) => void;
  /** What the user sent here, oldest first, for ↑/↓ (`sentMessages`); read only when they're pressed. */
  readonly history?: (() => ReadonlyArray<string>) | undefined;
  /**
   * ↑ in the empty prompt, ahead of history: takes a message still waiting to send for editing
   * and returns its text; null leaves ↑ to history.
   */
  readonly pending?: (() => string | null) | undefined;
  /** ↓ in the empty prompt, before history: true when it opened something (the Subagent list). */
  readonly down?: (() => boolean) | undefined;
  /** Shell mode: the draft is a command, set in mono. */
  readonly mono?: boolean | undefined;
  /** The `@` picker's file search in the session's directory; unset, `@` is just text. */
  readonly mentions?: MentionSearch | null | undefined;
  /** The session's Suggested Reply when it may be offered (`offeredReply`); shown while empty. */
  readonly suggestion?: OfferedReply | null | undefined;
}

const NO_HISTORY: ReadonlyArray<string> = [];

/** ↑ ↓ wrap within the list on show, and say which list the highlight belongs to. */
const moved = (
  list: Highlight["list"],
  active: number,
  by: number,
  rows: ReadonlyArray<unknown>
): Highlight => ({ list, at: (active + by + rows.length) % Math.max(1, rows.length) });

const optionsKey = (options: ReadonlyArray<CommandOption>) =>
  options.map((o) => `${o.sigil}${o.name}`).join("\u0000");

/** The one view above the prompt, from the editor as it stands and the composer's inputs. */
const viewOf = (
  now: { readonly typed: TypedWord | null; readonly draft: Draft },
  props: PromptEditorProps,
  dismissed: string | null,
  results: MentionResults,
  highlight: Highlight
): MenuView => {
  const { typed, draft } = now;

  return menuViewOf({
    typed,
    dismissed: typed !== null && typed.word === dismissed,
    mentionsOn: props.mentions != null,
    menu:
      typed === null
        ? null
        : matchMenu(typed.word, typed.atHead, props.options, draft.tokens, props.frecency),
    notice:
      typed === null
        ? null
        : noticeFor(typed.word, typed.atHead, draft.tokens, props.notice, props.options),
    loading: props.loading,
    listed: props.options.length > 0,
    results,
    highlight,
  });
};

export default function PromptEditor(props: PromptEditorProps) {
  const [draft, setDraft] = useState<Draft>(() => ({ ...EMPTY_DRAFT, text: props.value }));

  const [typed, setTyped] = useState<TypedWord | null>(null);
  const [highlight, setHighlight] = useState<Highlight>(FIRST_ROW);
  // The word esc was pressed on.
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Counts the words typed: a new `@` word never shows the last one's rows.
  const [word, setWord] = useState(0);
  // Where the word under the caret starts; null between words.
  const wordFrom = useRef<number | null>(null);

  const query = mentionQueryOf({
    typed,
    dismissed: typed !== null && typed.word === dismissed,
    mentionsOn: props.mentions != null,
  });

  const results = useMentionResults(props.mentions ?? null, query, word);
  const view = viewOf({ typed, draft }, props, dismissed, results, highlight);

  // The Turn whose Suggested Reply was used or dismissed; it stays gone for that Turn.
  const [replyGone, setReplyGone] = useState<string | null>(null);
  const reply = props.suggestion ?? null;

  const shownReply =
    reply !== null && !props.disabled && draft.text === "" && replyGone !== reply.turnId
      ? reply
      : null;

  const latest = useRef({ props, dismissed, results, highlight, replyGone });
  const emitted = useRef<string | null>(null);
  // ↑/↓'s place in history, and the text it last showed; any other edit returns to the draft.
  const cursor = useRef<HistoryCursor>(AT_DRAFT);
  const recalled = useRef<string | null>(null);

  useEffect(() => {
    latest.current = { props, dismissed, results, highlight, replyGone };
  });

  const run = (option: CommandOption | undefined) => {
    if (option === undefined) return;
    setHighlight(FIRST_ROW);
    latest.current.props.onPicked(option);

    if (insertsChip(option)) {
      handle.insertChip(option);

      return;
    }

    handle.removeTypedWord();

    if (option.action !== null) latest.current.props.onAction(option.action);
  };

  /**
   * The view as the editor stands now. Keys read this rather than the last
   * render, so ↵ right after a keystroke still picks instead of sending.
   */
  const live = (): MenuView => {
    const { props: current, dismissed: was, results: answers, highlight: at } = latest.current;

    return viewOf(handle.read(), current, was, answers, at);
  };

  /** ⇥ on a folder goes into it, searching inside; anything else becomes its mention chip. */
  const pickMention = (row: MentionRow | undefined, via: "enter" | "tab") => {
    if (row === undefined) return;
    setHighlight(FIRST_ROW);

    if (via === "tab" && row.kind === "folder") handle.replaceTypedWord(`@${row.path}`);
    else handle.insertMention(row);
  };

  /** The reply as the editor stands now, for the keys (like `live`). */
  const liveReply = (): OfferedReply | null => {
    const { props: current, replyGone: gone } = latest.current;
    const now = current.suggestion ?? null;

    if (now === null || current.disabled || now.turnId === gone) return null;

    return handle.read().draft.text === "" ? now : null;
  };

  const dropReply = (turnId: string) => {
    latest.current.replyGone = turnId;
    setReplyGone(turnId);
  };

  const acceptReply = () => {
    const now = liveReply();

    if (now === null) return;
    dropReply(now.turnId);
    handle.insertWhole(now.text);
  };

  const [handle] = useState(() => {
    const hooks = (): EditorHooks => ({
      options: () => latest.current.props.options,
      onDraft: (next) => {
        if (next.text !== recalled.current) cursor.current = AT_DRAFT;
        const offered = latest.current.props.suggestion;

        // Typing or pasting over the reply dismisses it for this Turn.
        if (next.text !== "" && offered != null) dropReply(offered.turnId);
        setDraft(next);
        emitted.current = next.text;
        latest.current.props.onChange(next.text);
      },
      onTypedWord: (word) => {
        setTyped((was) =>
          was?.word === word?.word && was?.atHead === word?.atHead && was?.from === word?.from
            ? was
            : word
        );
        setDismissed((was) => (was === word?.word ? was : null));
        const from = word?.from ?? null;

        // The word ended, or the caret jumped to another: the next list starts at its first row.
        if (from !== wordFrom.current) {
          wordFrom.current = from;
          setHighlight(FIRST_ROW);
          setWord((n) => n + 1);
        }
      },
      menu: {
        open: () => ownsKeys(live()),
        move: (by) =>
          MenuView.$match(live(), {
            Commands: ({ menu, active }) =>
              setHighlight(moved("commands", active, by, menu.options)),
            Mentions: ({ rows, active }) => setHighlight(moved("mentions", active, by, rows)),
            None: () => undefined,
            Notice: () => undefined,
            CommandsLoading: () => undefined,
            MentionsSearching: () => undefined,
            MentionsFailed: () => undefined,
          }),
        pick: (via) =>
          MenuView.$match(live(), {
            Commands: ({ menu, active }) => run(menu.options[active]),
            // Rows for an older query wait for this one's answer rather than pick a stale row.
            Mentions: ({ rows, active, current }) =>
              current ? pickMention(rows[active], via) : undefined,
            Notice: ({ notice }) => notice.action?.run(),
            None: () => undefined,
            CommandsLoading: () => undefined,
            MentionsSearching: () => undefined,
            MentionsFailed: () => undefined,
          }),
        dismiss: () => setDismissed(handle.read().typed?.word ?? null),
      },
      suggestion: {
        shown: () => liveReply() !== null,
        accept: acceptReply,
        dismiss: () => {
          const now = liveReply();

          if (now !== null) dropReply(now.turnId);
        },
      },
      recall: (toward) => {
        const empty = cursor.current.at === null && handle.read().draft.text === "";
        const taken = toward === -1 && empty ? (latest.current.props.pending?.() ?? null) : null;

        if (taken !== null) return taken;

        if (toward === 1 && empty && latest.current.props.down?.() === true) return true;
        const entries = latest.current.props.history?.() ?? NO_HISTORY;
        const step = stepHistory(entries, cursor.current, toward, handle.read().draft.text);

        if (step === null) return null;
        cursor.current = step.cursor;
        recalled.current = step.text;

        return step.text;
      },
      onSubmit: (queue) => latest.current.props.onSubmit(queue),
      onEscape: () => latest.current.props.onEscape(),
      takesFiles: () => latest.current.props.takesFiles,
    });

    return createPromptEditor(hooks, "Prompt");
  });

  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = root.current;

    if (element === null) return undefined;
    const unmount = handle.mount(element);

    if (latest.current.props.autoFocus) handle.focusEnd();

    return unmount;
  }, [handle]);

  // The draft lives outside (per session); set the editor only when it changed elsewhere.
  useEffect(() => {
    if (props.value === emitted.current) return;
    emitted.current = props.value;
    handle.setText(props.value);
  }, [handle, props.value]);

  useEffect(() => {
    handle.editor.setEditable(!props.disabled);
  }, [handle, props.disabled]);

  useEffect(() => {
    if (props.focusKey !== undefined) handle.focusEnd();
  }, [handle, props.focusKey]);

  useTypeToFocus(
    {
      ready: () => handle.editor.isEditable() && root.current?.isConnected === true,
      focusEnd: handle.focusEnd,
    },
    props.typeToFocus === true
  );

  const key = optionsKey(props.options);

  // A list that arrives after text was typed can make it a chip.
  useEffect(() => {
    if (key !== "") handle.retokenize();
  }, [handle, key]);

  const hover = (list: Highlight["list"]) => (at: number) => setHighlight({ list, at });

  const menuView = MenuView.$match(view, {
    None: () => null,
    Notice: ({ notice }) => <CommandNoticeCard notice={notice} />,
    CommandsLoading: () => <CommandsLoadingCard />,
    Commands: ({ menu, active }) => (
      <CommandMenu
        menu={menu}
        active={active}
        onPick={(i) => run(menu.options[i])}
        onHover={hover("commands")}
      />
    ),
    MentionsSearching: () => <MentionStatus text="Searching files…" />,
    MentionsFailed: ({ message }) => <MentionStatus text={message} />,
    Mentions: ({ rows, active, current }) => (
      <MentionMenu
        rows={rows}
        active={active}
        // As with ↵: a row of an older query waits for this one's answer.
        onPick={(i) => (current ? pickMention(rows[i], "enter") : undefined)}
        onHover={hover("mentions")}
      />
    ),
  });

  return (
    <div className={cn("relative grid min-w-0", props.disabled && "opacity-(--opacity-dimmed)")}>
      <div
        ref={root}
        role="textbox"
        aria-multiline="true"
        aria-placeholder={props.placeholder}
        aria-autocomplete="list"
        aria-expanded={!MenuView.$is("None")(view)}
        contentEditable={!props.disabled}
        suppressContentEditableWarning
        spellCheck={props.mono !== true}
        data-testid="composer-input"
        data-slot="prompt"
        onFocus={props.onFocus}
        className={cn(
          "text-body text-text-default composer-prompt max-h-60 [grid-area:1/1] min-h-(--text-body--line-height) w-full min-w-0 overflow-y-auto break-words whitespace-pre-wrap outline-none",
          props.mono === true && "font-mono"
        )}
        data-shell={props.mono === true ? "" : undefined}
      />
      <div role="status" aria-live="polite" className="sr-only">
        {shownReply === null ? "" : replyAnnouncement(shownReply.text)}
      </div>
      {shownReply !== null ? (
        <SuggestedReplyGhost reply={shownReply} onAccept={acceptReply} />
      ) : draft.text === "" ? (
        <div
          aria-hidden="true"
          className="text-body text-text-faint pointer-events-none absolute inset-x-0 top-0 truncate select-none"
        >
          {props.placeholder}
        </div>
      ) : null}
      {props.menuSlot === null || menuView === null ? null : createPortal(menuView, props.menuSlot)}
    </div>
  );
}
