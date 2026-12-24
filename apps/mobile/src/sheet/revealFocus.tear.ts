/**
 * A sheet's focused field under interleavings (ENG-1682): focus moving with or without a touch,
 * the keyboard and the body changing in any order within a frame, scrolling, and the sheet closing.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { createFocusReveal, type FocusReveal } from "./revealFocus.ts";

const FIELD_HEIGHT = 40;

/** Far enough apart that no viewport below shows two of them. */
const TOPS = [0, 400, 900] as const;

const FULL = 600;

const OVERLAPS = [0, 200, 300] as const;

interface Field {
  readonly top: number;
}

interface Sheet {
  reveal: FocusReveal;
  readonly waiting: Set<() => void>;
  focused: Field | null;
  overlap: number;
  /** The body's height as last laid out; the keyboard's change reaches it with a later `layout`. */
  viewport: number;
  offset: number;
  /** The user scrolled since the last change that reveals, so the field may be out of view. */
  userScrolled: boolean;
  closed: boolean;
  scrolls: number;
  /** Scrolls made in the last frame. */
  inFrame: number;
  scrolledClosed: boolean;
}

type Act =
  | { readonly op: "focus"; readonly field: number }
  | { readonly op: "blur" }
  | { readonly op: "keyboard"; readonly overlap: number }
  | { readonly op: "layout" }
  | { readonly op: "scroll"; readonly y: number }
  | { readonly op: "frame" }
  | { readonly op: "close" };

interface Snap {
  readonly closed: boolean;
  readonly frameDue: boolean;
  readonly layoutDue: boolean;
  /** The focused field is out of view under a keyboard, with nothing left that would reveal it. */
  readonly clipped: boolean;
  readonly inFrame: number;
  readonly scrolledClosed: boolean;
}

const bodyOf = (overlap: number) => FULL - overlap;

const open = (): Sheet => {
  const waiting = new Set<() => void>();
  let sheet: Sheet | null = null;

  const reveal = createFocusReveal<Field>({
    focused: () => sheet?.focused ?? null,
    measure: (field, found) => found(field.top, FIELD_HEIGHT),
    scrollTo: (y) => {
      if (sheet === null) return;
      sheet.scrolls += 1;
      sheet.scrolledClosed ||= sheet.closed;
      sheet.offset = y;
      sheet.reveal.scrolled(y);
    },
    nextFrame: (run) => {
      waiting.add(run);

      return () => void waiting.delete(run);
    },
  });

  sheet = {
    reveal,
    waiting,
    focused: null,
    overlap: 0,
    viewport: FULL,
    offset: 0,
    userScrolled: false,
    closed: false,
    scrolls: 0,
    inFrame: 0,
    scrolledClosed: false,
  };
  reveal.bodyLaidOut(FULL);

  return sheet;
};

const frame = (sheet: Sheet) => {
  const before = sheet.scrolls;
  const due = [...sheet.waiting];

  sheet.waiting.clear();

  for (const run of due) run();
  sheet.inFrame = sheet.scrolls - before;
};

const run = (sheet: Sheet, a: Act) => {
  if (a.op === "frame") return frame(sheet);

  if (a.op === "focus") {
    sheet.focused = { top: TOPS[a.field] ?? 0 };
    sheet.userScrolled = false;

    return sheet.reveal.fieldFocused();
  }

  if (a.op === "blur") {
    sheet.focused = null;

    return;
  }

  if (a.op === "keyboard") {
    sheet.overlap = a.overlap;
    sheet.userScrolled = false;

    return sheet.reveal.overlapChanged(a.overlap);
  }

  if (a.op === "layout") {
    sheet.viewport = bodyOf(sheet.overlap);
    sheet.userScrolled = false;

    return sheet.reveal.bodyLaidOut(sheet.viewport);
  }

  if (a.op === "scroll") {
    sheet.offset = a.y;
    sheet.userScrolled = true;

    return sheet.reveal.scrolled(a.y);
  }

  sheet.closed = true;
  sheet.reveal.dispose();
};

const observe = (s: Sheet): Snap => {
  const frameDue = s.waiting.size > 0;
  const layoutDue = s.viewport !== bodyOf(s.overlap);

  const hidden =
    s.focused !== null &&
    (s.focused.top < s.offset || s.focused.top + FIELD_HEIGHT > s.offset + s.viewport);

  return {
    closed: s.closed,
    frameDue,
    layoutDue,
    clipped: hidden && s.overlap > 0 && !s.userScrolled && !s.closed && !frameDue && !layoutDue,
    inFrame: s.inFrame,
    scrolledClosed: s.scrolledClosed,
  };
};

const sheetHost = host<Sheet, Act, null, Snap>({
  open,
  act: (sheet, a) => {
    run(sheet, a);

    return null;
  },
  observe,
});

export default test<Act, undefined, { sheet: typeof sheetHost }>({
  id: "mobile-sheet-focus-reveal",
  maxSteps: 16,
  hosts: { sheet: sheetHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.sheet;

    if (s.closed) return s.frameDue ? [choice<Act>({ op: "frame" })] : [];

    return [
      ...TOPS.map((_, field) => choice<Act>({ op: "focus", field }, 2)),
      ...OVERLAPS.map((overlap) => choice<Act>({ op: "keyboard", overlap }, 2)),
      ...(s.layoutDue ? [choice<Act>({ op: "layout" }, 6)] : []),
      ...(s.frameDue ? [choice<Act>({ op: "frame" }, 6)] : []),
      choice<Act>({ op: "scroll", y: 200 }),
      choice<Act>({ op: "blur" }),
      choice<Act>({ op: "close" }),
    ];
  },
  act(w, a) {
    w.hosts.sheet.send(a);
  },
  check(w) {
    const s = w.snapshots.sheet;

    assert(!s.clipped, "focused-field-in-view", "the focused field stayed under the keyboard");
    assert(s.inFrame <= 1, "one-scroll-per-frame", `${s.inFrame} scrolls in one frame`);
    assert(!s.scrolledClosed, "closed-never-scrolls", "a closed sheet scrolled");
  },
});
