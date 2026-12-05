/**
 * The G2 figure's glasses app as a pure state, after extensions/even-g2's model: screens,
 * their text, and what tap, hold, double-tap and scroll do on each.
 */

export type GlassState = "needs-you" | "working" | "idle";

export type GlassRow = {
  readonly id: string;
  readonly title: string;
  readonly state: GlassState;
  readonly approval: { readonly title: string; readonly detail: string } | null;
  readonly last: string;
};

export type Screen =
  | { readonly kind: "sessions"; readonly index: number }
  | { readonly kind: "session"; readonly id: string }
  | { readonly kind: "menu"; readonly id: string; readonly index: number }
  | { readonly kind: "listening"; readonly id: string; readonly words: number }
  | {
      readonly kind: "review";
      readonly id: string;
      readonly words: number;
      readonly index: number;
    };

export type Glass = {
  readonly rows: readonly GlassRow[];
  readonly screen: Screen;
  readonly notice: string | null;
};

export type Input = "tap" | "double-tap" | "hold" | "release" | "up" | "down" | "word";

export const HOST = "Mac Studio";

export const SPOKEN = "Add the upgrade steps for the new database and keep it short".split(" ");

export const INITIAL: Glass = {
  rows: [
    {
      id: "login",
      title: "Fix the flaky login test",
      state: "needs-you",
      approval: { title: "Run the login tests", detail: "bun test test/login.test.ts" },
      last: "Last turn: Find out why the login test fails on CI",
    },
    {
      id: "billing",
      title: "Migrate the billing tables",
      state: "working",
      approval: null,
      last: "Last turn: Move invoices to the new schema",
    },
    {
      id: "notes",
      title: "Draft the release notes",
      state: "idle",
      approval: null,
      last: "Last reply: The notes for 0.12 are in CHANGELOG.md. Want the upgrade steps too?",
    },
  ],
  screen: { kind: "sessions", index: 0 },
  notice: null,
};

export const LABEL: Record<GlassState, string> = {
  "needs-you": "Needs you",
  working: "Working",
  idle: "Idle",
};

const REPLIES = ["Go ahead", "Run the tests", "Summarize where you are"];

type Item = { readonly label: string; readonly run: (glass: Glass, row: GlassRow) => Glass };

const patch = (glass: Glass, id: string, change: Partial<GlassRow>, notice: string): Glass => ({
  rows: glass.rows.map((row) => (row.id === id ? { ...row, ...change } : row)),
  screen: { kind: "session", id },
  notice,
});

/** The actions menu, as the app builds it: approval answers, Interrupt, replies, Speak. */
export function menuOf(row: GlassRow): readonly Item[] {
  if (row.approval !== null)
    return [
      {
        label: "Approve",
        run: (g, r) => patch(g, r.id, { state: "working", approval: null }, "Approved"),
      },
      {
        label: "Deny",
        run: (g, r) => patch(g, r.id, { state: "working", approval: null }, "Denied"),
      },
      {
        label: "Interrupt",
        run: (g, r) => patch(g, r.id, { state: "idle", approval: null }, "Interrupted"),
      },
    ];

  if (row.state === "working")
    return [
      { label: "Interrupt", run: (g, r) => patch(g, r.id, { state: "idle" }, "Interrupted") },
    ];

  return [
    ...REPLIES.map((text) => ({
      label: `Reply: ${text}`,
      run: (g: Glass, r: GlassRow) =>
        patch(g, r.id, { state: "working", last: `Last turn: ${text}` }, "Sent"),
    })),
    {
      label: "Speak a reply",
      run: (g: Glass, r: GlassRow) => ({
        ...g,
        screen: { kind: "listening", id: r.id, words: 0 },
        notice: null,
      }),
    },
  ];
}

export const REVIEW = ["Send", "Retry", "Cancel"];

export const spoken = (words: number) => SPOKEN.slice(0, words).join(" ");

const clamp = (index: number, count: number) => Math.max(0, Math.min(count - 1, index));

const MOVE: Partial<Record<Input, number>> = { down: 1, up: -1 };

const moveBy = (input: Input) => MOVE[input] ?? 0;

function onSessions(glass: Glass, index: number, input: Input): Glass {
  const row = glass.rows[index];

  if (input === "tap" && row !== undefined)
    return { ...glass, screen: { kind: "session", id: row.id }, notice: null };

  return {
    ...glass,
    screen: { kind: "sessions", index: clamp(index + moveBy(input), glass.rows.length) },
  };
}

function onSession(glass: Glass, row: GlassRow, input: Input): Glass {
  if (input === "tap")
    return { ...glass, screen: { kind: "menu", id: row.id, index: 0 }, notice: null };

  if (input === "hold")
    return { ...glass, screen: { kind: "listening", id: row.id, words: 0 }, notice: null };

  if (input === "double-tap") {
    const index = glass.rows.findIndex((r) => r.id === row.id);

    return { ...glass, screen: { kind: "sessions", index }, notice: null };
  }

  return glass;
}

function onMenu(glass: Glass, row: GlassRow, index: number, input: Input): Glass {
  const items = menuOf(row);

  if (input === "double-tap") return { ...glass, screen: { kind: "session", id: row.id } };

  if (input === "tap") return items[index]?.run(glass, row) ?? glass;

  return {
    ...glass,
    screen: { kind: "menu", id: row.id, index: clamp(index + moveBy(input), items.length) },
  };
}

function onListening(glass: Glass, id: string, words: number, input: Input): Glass {
  if (input === "word")
    return {
      ...glass,
      screen: { kind: "listening", id, words: Math.min(words + 1, SPOKEN.length) },
    };

  if (input === "release" || input === "tap")
    return { ...glass, screen: { kind: "review", id, words: Math.max(words, 1), index: 0 } };

  if (input === "double-tap") return { ...glass, screen: { kind: "session", id } };

  return glass;
}

function onReview(glass: Glass, id: string, words: number, index: number, input: Input): Glass {
  if (input === "double-tap") return { ...glass, screen: { kind: "session", id } };

  if (input !== "tap")
    return {
      ...glass,
      screen: { kind: "review", id, words, index: clamp(index + moveBy(input), 3) },
    };

  if (index === 0)
    return patch(glass, id, { state: "working", last: `Last turn: ${spoken(words)}` }, "Sent");

  if (index === 1) return { ...glass, screen: { kind: "listening", id, words: 0 } };

  return { ...glass, screen: { kind: "session", id } };
}

/** What one input does on the screen that shows. */
export function step(glass: Glass, input: Input): Glass {
  const { screen } = glass;

  if (screen.kind === "sessions") return onSessions(glass, screen.index, input);
  const row = glass.rows.find((r) => r.id === screen.id);

  if (row === undefined) return glass;

  switch (screen.kind) {
    case "session":
      return onSession(glass, row, input);
    case "menu":
      return onMenu(glass, row, screen.index, input);
    case "listening":
      return onListening(glass, row.id, screen.words, input);
    case "review":
      return onReview(glass, row.id, screen.words, screen.index, input);
  }
}
