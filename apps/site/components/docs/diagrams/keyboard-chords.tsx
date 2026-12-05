"use client";

/**
 * One chord, a job per view: the keymap's shared chords (apps/desktop/src/shared/keymap*.ts),
 * read view by view. Pressing a listed chord while the figure has focus picks its row.
 */
import { cn, Kbd, SegmentedControl } from "@polaris/ui";
import { type KeyboardEvent, useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";

const VIEWS = ["Orchestrate", "Review", "Edit", "Data", "Traces", "Requests"] as const;

type View = (typeof VIEWS)[number];

type Chord = {
  readonly id: string;
  readonly keys: string;
  /** What it does in Orchestrate and wherever a view has no job of its own; null: nothing. */
  readonly base: string | null;
  readonly views: Partial<Record<View, string>>;
  readonly matches: (event: KeyboardEvent<HTMLElement>, mod: boolean) => boolean;
};

const ctrlOnly = (event: KeyboardEvent<HTMLElement>) => event.ctrlKey && !event.metaKey;

const CHORDS: readonly Chord[] = [
  {
    id: "l",
    keys: "⌘L",
    base: "Focus the composer",
    views: {
      Edit: "Add the selection to the agent session",
      Data: "Add the selected rows to the agent session",
      Traces: "Add the selected trace to the agent session",
    },
    matches: (e, mod) => mod && e.key.toLowerCase() === "l",
  },
  {
    id: "s",
    keys: "⌘S",
    base: null,
    views: {
      Edit: "Save the file",
      Data: "Commit the staged changes",
      Requests: "Save the request",
    },
    matches: (e, mod) => mod && e.key.toLowerCase() === "s",
  },
  {
    id: "n",
    keys: "⌘N",
    base: "Start a new agent session",
    views: { Requests: "Make a new request" },
    matches: (e, mod) => mod && e.key.toLowerCase() === "n",
  },
  {
    id: "enter",
    keys: "⌘↵",
    base: "Queue a follow-up for after the turn",
    views: { Review: "Accept, in the accept panel", Requests: "Send the request" },
    matches: (e, mod) => mod && e.key === "Enter",
  },
  {
    id: "tab",
    keys: "⌃Tab",
    base: "Go to the next agent session",
    views: { Edit: "Go to the next editor tab" },
    matches: (e) => ctrlOnly(e) && e.key === "Tab" && !e.shiftKey,
  },
  {
    id: "one",
    keys: "⌃1",
    base: "Switch to the first workspace in the top bar",
    views: { Review: "Open the first review in the queue" },
    matches: (e) => ctrlOnly(e) && e.code === "Digit1",
  },
  {
    id: "esc",
    keys: "Esc",
    base: "Stop the turn, from the composer",
    views: { Edit: "Dismiss the prediction, while one shows" },
    matches: (e) => e.key === "Escape",
  },
];

/** ⌘ is Command on a Mac and Ctrl elsewhere, as the Desktop App reads it. */
const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function ViewPicker({
  view,
  onView,
}: {
  readonly view: View;
  readonly onView: (view: View) => void;
}) {
  const halves = [VIEWS.slice(0, 3), VIEWS.slice(3)] as const;

  return (
    <div className="@container">
      <div className="hidden @[520px]:block">
        <SegmentedControl<View>
          aria-label="View"
          variant="fill"
          pill
          value={view}
          onValueChange={onView}
          options={VIEWS.map((v) => ({ value: v, label: v }))}
        />
      </div>
      <div className="flex flex-col gap-1.5 @[520px]:hidden">
        {halves.map((half) => (
          <SegmentedControl<View>
            key={half[0]}
            aria-label={`View: ${half.join(", ")}`}
            variant="fill"
            pill
            value={half.includes(view) ? view : null}
            onValueChange={onView}
            options={half.map((v) => ({ value: v, label: v }))}
          />
        ))}
      </div>
    </div>
  );
}

function ChordRow({
  chord,
  view,
  pressed,
  onPress,
}: {
  readonly chord: Chord;
  readonly view: View;
  readonly pressed: boolean;
  readonly onPress: () => void;
}) {
  const own = chord.views[view];
  const action = own ?? chord.base;

  return (
    <li>
      <button
        type="button"
        onClick={onPress}
        aria-pressed={pressed}
        className={cn(
          "flex w-full cursor-default items-start gap-3 rounded-[10px] px-3 py-2 text-left",
          pressed ? "bg-fill-selected" : "hover:bg-fill-hover"
        )}
      >
        <span className="flex w-12 shrink-0 pt-px">
          <Kbd>{chord.keys}</Kbd>
        </span>
        <span
          className={cn(
            "text-body min-w-0 flex-1",
            own === undefined ? "text-text-default" : "text-text-strong font-medium",
            action === null && "text-text-subtle"
          )}
        >
          {action ?? `Nothing in ${view}`}
        </span>
        {own === undefined ? null : (
          <span className="text-caption text-text-subtle hidden shrink-0 pt-px @[420px]:inline">
            only in {view}
          </span>
        )}
      </button>
    </li>
  );
}

/** Pick a view, or press a chord, and see what each shared chord does there. */
export function KeyboardChords() {
  const [view, setView] = useState<View>("Orchestrate");
  const [pressed, setPressed] = useState<string | null>(null);
  const changed = CHORDS.filter((c) => c.views[view] !== undefined).length;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const mod = isMac() ? event.metaKey : event.ctrlKey;
    const hit = CHORDS.find((c) => c.matches(event, mod));

    if (hit === undefined) return;
    event.preventDefault();
    setPressed(hit.id);
  };

  return (
    <section
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label="Shortcuts that change with the view. Focus the figure and press a listed shortcut to find its row."
      className="focus-visible:outline-starlight rounded-[18px] focus-visible:outline-2 focus-visible:outline-offset-4"
    >
      <InstrumentFigure
        label="What each shared shortcut does in each view"
        header={{ title: "Same keys, different views", state: view }}
        wells={[
          <WellBody key="views">
            <ViewPicker view={view} onView={setView} />
          </WellBody>,
          <div key="rows" className="@container">
            <ul className="flex flex-col gap-0.5 p-1.5" aria-live="polite">
              {CHORDS.map((chord) => (
                <ChordRow
                  key={chord.id}
                  chord={chord}
                  view={view}
                  pressed={pressed === chord.id}
                  onPress={() => setPressed(chord.id)}
                />
              ))}
            </ul>
          </div>,
        ]}
        footer={{
          status:
            changed === 0
              ? "the default jobs · press a shortcut to find it"
              : `${changed} of ${CHORDS.length} change in ${view} · press a shortcut to find it`,
        }}
      />
    </section>
  );
}
