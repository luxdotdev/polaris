import { describe, expect, test } from "bun:test";
import { createFocusReveal } from "./revealFocus.ts";

interface Field {
  readonly top: number;
  readonly height: number;
}

const setup = (overlap = 0) => {
  let focused: Field | null = null;
  const waiting = new Set<() => void>();
  const scrolls: number[] = [];

  const reveal = createFocusReveal<Field>(
    {
      focused: () => focused,
      measure: (field, found) => found(field.top, field.height),
      scrollTo: (y) => scrolls.push(y),
      nextFrame: (run) => {
        waiting.add(run);

        return () => void waiting.delete(run);
      },
    },
    overlap
  );

  return {
    reveal,
    scrolls,
    focus: (field: Field) => {
      focused = field;
      reveal.fieldFocused();
    },
    blur: () => {
      focused = null;
    },
    frame: () => {
      const due = [...waiting];

      waiting.clear();

      for (const run of due) run();
    },
  };
};

describe("revealing the focused field", () => {
  const first = { top: 100, height: 40 };
  const lower = { top: 400, height: 40 };

  test("a keyboard that rises after the focus reveals the field it covers", () => {
    const { reveal, scrolls, focus, frame } = setup();

    reveal.bodyLaidOut(600);
    focus(lower);
    frame();
    expect(scrolls).toEqual([]);

    reveal.overlapChanged(280);
    reveal.bodyLaidOut(300);
    frame();
    expect(scrolls).toEqual([150]);
  });

  test("a resize's keyboard and layout changes scroll once, against the final layout (ENG-1682)", () => {
    const { reveal, scrolls, focus, frame } = setup();

    reveal.bodyLaidOut(430);
    focus(lower);
    // The keyboard's change lands before the body shrinks: 430 would scroll to 20 first.
    reveal.overlapChanged(200);
    reveal.bodyLaidOut(350);
    reveal.overlapChanged(280);
    reveal.bodyLaidOut(300);
    frame();

    expect(scrolls).toEqual([150]);
  });

  test("a focus that comes with no touch, long after the keyboard rose, reveals its field (ENG-1682)", () => {
    const { reveal, scrolls, focus, frame } = setup();

    reveal.bodyLaidOut(300);
    focus(first);
    reveal.overlapChanged(280);
    frame();
    expect(scrolls).toEqual([]);

    focus(lower);
    frame();
    expect(scrolls).toEqual([150]);
  });

  test("a keyboard already up when the sheet opens counts as covering", () => {
    const { reveal, scrolls, focus, frame } = setup(280);

    reveal.bodyLaidOut(300);
    focus(lower);
    frame();

    expect(scrolls).toEqual([150]);
  });

  test("a field that lost the focus before the frame scrolls nothing", () => {
    const { reveal, scrolls, focus, blur, frame } = setup(280);

    reveal.bodyLaidOut(300);
    focus(lower);
    blur();
    frame();

    expect(scrolls).toEqual([]);
  });

  test("a closed sheet scrolls nothing", () => {
    const { reveal, scrolls, focus, frame } = setup(280);

    reveal.bodyLaidOut(300);
    focus(lower);
    reveal.dispose();
    frame();

    expect(scrolls).toEqual([]);
  });
});
