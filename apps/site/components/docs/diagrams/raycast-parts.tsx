/**
 * The Raycast figure's data and small parts: agent session rows as the Polaris extension lists
 * them (extensions/raycast), its state icons and tags, and each row's actions with shortcuts.
 */
import { cn } from "@polaris/ui";

export type RowState = "needs-you" | "working" | "idle";

export type Row = {
  readonly id: string;
  readonly title: string;
  readonly state: RowState;
  /** The waiting approval's title, else the last turn. */
  readonly subtitle: string;
  readonly command: string | null;
  readonly workspace: string;
  readonly host: string;
  readonly ago: string;
  readonly harness: string;
  readonly turns: number;
  readonly pinned: boolean;
};

export const ROWS: readonly Row[] = [
  {
    id: "s-login",
    title: "Fix the flaky login test",
    state: "needs-you",
    subtitle: "Run the login tests",
    command: "bun test test/login.test.ts",
    workspace: "polaris",
    host: "Mac Studio",
    ago: "2m",
    harness: "Claude Code",
    turns: 4,
    pinned: false,
  },
  {
    id: "s-billing",
    title: "Migrate the billing tables",
    state: "working",
    subtitle: "Move invoices to the new schema",
    command: null,
    workspace: "api",
    host: "devbox",
    ago: "6m",
    harness: "Codex",
    turns: 7,
    pinned: false,
  },
  {
    id: "s-queue",
    title: "Upgrade the queue client",
    state: "working",
    subtitle: "Bump to v5 and fix the callers",
    command: null,
    workspace: "api",
    host: "devbox",
    ago: "12m",
    harness: "Claude Code",
    turns: 3,
    pinned: false,
  },
  {
    id: "s-notes",
    title: "Draft the release notes",
    state: "idle",
    subtitle: "Summarize what changed since 0.11",
    command: null,
    workspace: "polaris",
    host: "Mac Studio",
    ago: "1h",
    harness: "Codex",
    turns: 2,
    pinned: false,
  },
  {
    id: "s-theme",
    title: "Add dark mode to settings",
    state: "idle",
    subtitle: "Use the theme tokens",
    command: null,
    workspace: "web",
    host: "Mac Studio",
    ago: "3h",
    harness: "Claude Code",
    turns: 9,
    pinned: false,
  },
];

export const SECTIONS: readonly { readonly state: RowState; readonly title: string }[] = [
  { state: "needs-you", title: "Needs You" },
  { state: "working", title: "Working" },
  { state: "idle", title: "Idle" },
];

export const STATE_LABEL: Record<RowState, string> = {
  "needs-you": "Needs you",
  working: "Working",
  idle: "Idle",
};

export type ActionId =
  | "open"
  | "send"
  | "approve"
  | "deny"
  | "interrupt"
  | "details"
  | "pin"
  | "copy";

export type Action = { readonly id: ActionId; readonly title: string; readonly keys: string };

/** The action panel for a row, in the extension's sections and order. */
export function actionsFor(row: Row, showingDetail: boolean): readonly (readonly Action[])[] {
  const first: Action[] = [{ id: "open", title: "Open in Polaris", keys: "↵" }];

  if (row.state === "idle") first.push({ id: "send", title: "Send Turn", keys: "⌘T" });

  if (row.command !== null)
    first.push(
      { id: "approve", title: "Approve", keys: "⌘⇧A" },
      { id: "deny", title: "Deny", keys: "⌘⇧D" }
    );

  if (row.state !== "idle") first.push({ id: "interrupt", title: "Interrupt", keys: "⌘." });

  return [
    first,
    [
      { id: "details", title: showingDetail ? "Hide Details" : "Show Details", keys: "⌘D" },
      { id: "pin", title: row.pinned ? "Unpin Session" : "Pin Session", keys: "⌘⇧P" },
      { id: "copy", title: "Copy Session ID", keys: "⌘⇧C" },
    ],
  ];
}

/** The keyboard shortcut an event presses, as the action panel writes it; null for none. */
export function keysOf(event: {
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly key: string;
}): string | null {
  if (!event.metaKey) return event.key === "Enter" ? "↵" : null;

  const key = event.key === "." ? "." : event.key.toUpperCase();

  return `⌘${event.shiftKey ? "⇧" : ""}${key}`;
}

/** Raycast's icons for these states: a bell, a circle a quarter full, an empty circle. */
export function StateGlyph({ state }: { readonly state: RowState }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("shrink-0", state === "needs-you" ? "text-needs-you-text" : "text-text-subtle")}
    >
      {state === "needs-you" ? (
        <path
          d="M8 2.5a3.5 3.5 0 0 0-3.5 3.5v2.6L3.2 11h9.6l-1.3-2.4V6A3.5 3.5 0 0 0 8 2.5ZM6.5 12.5a1.5 1.5 0 0 0 3 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      ) : (
        <>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
          {state === "working" ? (
            <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8H8Z" fill="currentColor" />
          ) : null}
        </>
      )}
    </svg>
  );
}

export function StateTag({ state }: { readonly state: RowState }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-[5px] px-1.5 py-px text-[11px] leading-4",
        state === "needs-you"
          ? "bg-needs-you-fill text-needs-you-text"
          : "text-text-subtle bg-[light-dark(#0000000d,#ffffff12)]"
      )}
    >
      {STATE_LABEL[state]}
    </span>
  );
}

export function Keys({ keys }: { readonly keys: string }) {
  return (
    <span className="flex shrink-0 gap-0.5">
      {Array.from(keys).map((key, i) => (
        <kbd
          key={`${key}${i}`}
          className="text-text-subtle grid h-[18px] min-w-[18px] place-items-center rounded-[4px] bg-[light-dark(#0000000d,#ffffff14)] px-1 font-sans text-[11px]"
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}

/** The Polaris extension's command icon: a four-point star. */
export function PolarisMark() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="text-starlight">
      <path d="M7 0.5 8.3 5.7 13.5 7 8.3 8.3 7 13.5 5.7 8.3 0.5 7 5.7 5.7Z" fill="currentColor" />
    </svg>
  );
}

export function PinGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      aria-label="Pinned"
      className="text-text-subtle shrink-0"
    >
      <path
        d="M5 1.5h4l-.6 3.6L10.5 7.5h-7l2.1-2.4ZM7 7.5V12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}
