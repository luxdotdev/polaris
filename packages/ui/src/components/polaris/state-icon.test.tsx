import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import {
  PixelArchiveIcon,
  PixelFailedIcon,
  PixelHandIcon,
  PixelHourglassIcon,
  PixelTerminalIcon,
} from "../../icons/pixel";
import { SEVERITIES, SEVERITY_MARKS, SeverityBadge } from "./severity-badge";
import { SESSION_STATES, STATE_GLYPHS, STATE_LABELS, StateIcon } from "./state-icon";

afterEach(cleanup);

/** DESIGN.md's Session State table: each state's drawn form and tone. */
const DRAWN = [
  ["starting", "still dither", "polaris-dither"],
  ["working", "moving dither", "polaris-dither"],
  ["needs-you", "hand", "text-needs-you"],
  ["idle", "solid dot", "bg-text-subtle"],
  ["in-terminal", "terminal", "text-text-subtle"],
  ["dormant", "hollow dot", "border-text-faint"],
  ["failed", "failed", "text-failed"],
  ["limited", "hourglass", "text-text-subtle"],
  ["archived", "archive", "text-text-subtle"],
] as const;

const PIXEL_ICONS = {
  hand: PixelHandIcon,
  terminal: PixelTerminalIcon,
  failed: PixelFailedIcon,
  hourglass: PixelHourglassIcon,
  archive: PixelArchiveIcon,
};

/** What a rendered state icon draws, told by its pixels rather than its data attributes. */
function formOf(icon: HTMLElement): string | undefined {
  const svg = icon.querySelector("svg");

  if (svg !== null) {
    return Object.entries(PIXEL_ICONS).find(([, Icon]) => {
      const { container } = render(<Icon />);

      return container.querySelector("svg")?.innerHTML === svg.innerHTML;
    })?.[0];
  }

  if (icon.querySelector(".polaris-dither") !== null)
    return icon.querySelector("[data-moving]") === null ? "still dither" : "moving dither";

  return icon.querySelector(".border") === null ? "solid dot" : "hollow dot";
}

describe("StateIcon", () => {
  test("gives every state its own form, so none is told apart by colour alone", () => {
    expect(new Set(Object.values(STATE_GLYPHS)).size).toBe(SESSION_STATES.length);
  });

  test.each(DRAWN)(
    "%s is a labelled glyph with no visible text, drawn as %s",
    (state, form, tone) => {
      const { getByRole } = render(<StateIcon state={state} harness="claude" />);
      const icon = getByRole("img", { name: STATE_LABELS[state] });

      expect(icon.textContent).toBe("");
      expect(icon.childElementCount).toBe(1);
      expect(formOf(icon)).toBe(form);
      expect(icon.firstElementChild?.getAttribute("class")?.split(" ")).toContain(tone);
    }
  );

  test("the table covers every Session State", () => {
    expect(DRAWN.map(([state]) => state).toSorted()).toEqual(SESSION_STATES.toSorted());
  });

  test("only Working moves", () => {
    for (const state of SESSION_STATES) {
      const { container } = render(<StateIcon state={state} harness="codex" />);
      const moving = container.querySelectorAll("[data-moving]").length;

      expect(moving).toBe(state === "working" ? 1 : 0);
      cleanup();
    }
  });
});

describe("SeverityBadge", () => {
  test("always carries its label and its own mark", () => {
    for (const severity of SEVERITIES) {
      const { container } = render(<SeverityBadge severity={severity} />);
      const badge = container.querySelector("[data-slot=severity-badge]");

      expect(badge?.textContent).toBe(severity[0]?.toUpperCase() + severity.slice(1));
      expect(badge?.querySelector("svg")?.getAttribute("data-mark")).toBe(SEVERITY_MARKS[severity]);
      cleanup();
    }

    expect(new Set(Object.values(SEVERITY_MARKS)).size).toBe(SEVERITIES.length);
  });

  test("keeps the label for screen readers when showing a count", () => {
    const { container } = render(<SeverityBadge severity="high" count={3} />);

    expect(container.textContent).toBe("High3");
  });

  test("dims low confidence, but never a Critical", () => {
    for (const severity of SEVERITIES) {
      const { container } = render(<SeverityBadge severity={severity} lowConfidence />);
      const dimmed = container.querySelector("[data-dimmed]") !== null;

      expect(dimmed).toBe(severity !== "critical");
      cleanup();
    }
  });
});

describe("leaving Working", () => {
  beforeEach(() => jest.useFakeTimers());

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  const advance = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));

  test("fades the dither out over 200ms, then removes it", async () => {
    const { container, rerender } = render(<StateIcon state="working" harness="claude" />);

    rerender(<StateIcon state="idle" harness="claude" />);

    const leaving = container.querySelector("[data-leaving]");

    expect(leaving).not.toBeNull();
    expect(leaving?.hasAttribute("data-moving")).toBe(true);
    expect(container.querySelector("[data-glyph=dot-solid]")).not.toBeNull();

    await advance(199);
    expect(container.querySelector("[data-leaving]")).not.toBeNull();
    await advance(1);
    expect(container.querySelector("[data-leaving]")).toBeNull();
  });

  test("Working resumed mid-exit keeps the same dither, so it resumes instead of replaying", async () => {
    const { container, rerender } = render(<StateIcon state="working" harness="claude" />);
    const dither = container.querySelector(".polaris-dither");

    rerender(<StateIcon state="idle" harness="claude" />);
    expect(container.querySelector(".polaris-dither") === dither).toBe(true);
    expect(dither?.hasAttribute("data-leaving")).toBe(true);

    await advance(100);
    rerender(<StateIcon state="working" harness="claude" />);
    expect(container.querySelector(".polaris-dither") === dither).toBe(true);
    expect(container.querySelectorAll("[data-leaving]").length).toBe(0);
    expect(container.querySelectorAll("[data-moving]").length).toBe(1);

    rerender(<StateIcon state="idle" harness="claude" />);
    await advance(200);
    expect(container.querySelectorAll(".polaris-dither").length).toBe(0);
  });

  test("never leaves from another state", () => {
    const { container, rerender } = render(<StateIcon state="idle" harness="claude" />);

    rerender(<StateIcon state="needs-you" harness="claude" />);
    expect(container.querySelector("[data-leaving]")).toBeNull();
  });
});
