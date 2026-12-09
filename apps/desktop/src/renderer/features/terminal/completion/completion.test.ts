import { beforeAll, describe, expect, test } from "bun:test";
import { preloadSpec, type GeneratorRequest } from "@polaris/command-completion";
import type { PromptReading } from "../prompt/index.ts";
import { createCompletion, GENERATOR_DEBOUNCE_MS, STALE_INPUT_MS } from "./controller.ts";
import { acceptInput, BACKSPACE, codePointLength, utf16Index } from "./text.ts";

beforeAll(async () => {
  await preloadSpec("git");
});

interface Timer {
  readonly at: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/** A Terminal's completion over a prompt the test types into, with a clock it advances. */
const harness = (options: { readonly generators?: boolean } = {}) => {
  let reading: PromptReading = { atPrompt: true, line: "", cursor: 0, anchor: { col: 0, row: 0 } };
  let now = 0;
  const timers: Array<Timer> = [];
  const written: Array<string> = [];
  const generated: Array<GeneratorRequest> = [];

  const completion = createCompletion({
    terminalId: "t1",
    reading: () => reading,
    write: (text) => written.push(text),
    frame: (fn) => fn(),
    now: () => now,
    setTimer: (fn, ms) => {
      const timer: Timer = { at: now + ms, fn, cancelled: false };

      timers.push(timer);

      return () => {
        timer.cancelled = true;
      };
    },
  });

  completion.configure({
    runGenerator:
      options.generators === true
        ? async (request) => {
            generated.push(request);

            return { stdout: "main\nmaster\n", exitCode: 0, truncated: false, cached: false };
          }
        : null,
    cwd: () => "/home/me/repo",
  });
  completion.setEnabled(true);

  /** The shell echoed `line` with the cursor at its end (or at `cursor` code points). */
  const show = (line: string, cursor = codePointLength(line)) => {
    reading = { atPrompt: true, line, cursor, anchor: { col: 2 + cursor, row: 3 } };
    completion.changed();
  };

  const key = (key: string, type = "keydown", mods: Partial<KeyboardEventInit> = {}) => {
    let prevented = false;

    const taken = completion.handleKey({
      key,
      type,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      ...mods,
      preventDefault: () => {
        prevented = true;
      },
    });

    return { taken, prevented };
  };

  const advance = (ms: number) => {
    now += ms;

    for (const timer of timers.splice(0))
      if (timer.at > now) timers.push(timer);
      else if (!timer.cancelled) timer.fn();
  };

  const names = () => completion.view().items.map((i) => i.name);
  const selected = () => completion.view().items[completion.view().selected]?.name;

  return { completion, show, key, advance, written, generated, names, selected, now: () => now };
};

describe("the popup opens itself", () => {
  test("on a match, with the first match selected", () => {
    const h = harness();

    h.show("git che");

    expect(h.completion.view().open).toBe(true);
    expect(h.completion.view().selected).toBe(0);
    expect(h.selected()).toBe("checkout");
  });

  test("not on an empty word, so Enter after a space runs the command", () => {
    const h = harness();

    h.show("git ");

    expect(h.completion.view().open).toBe(false);
    expect(h.key("Enter").taken).toBe(false);
  });

  test("never while Settings → Terminal's switch is off", () => {
    const h = harness();

    h.show("git che");
    expect(h.completion.view().open).toBe(true);

    h.completion.setEnabled(false);
    expect(h.completion.view().open).toBe(false);

    h.show("git chec");
    expect(h.completion.view().open).toBe(false);
    expect(h.key("Tab").taken).toBe(false);
  });
});

describe("keys (ADR 0143)", () => {
  test("↓ and ↑ move through the list, wrapping at its ends", () => {
    const h = harness();

    h.show("git che");
    const names = h.names();

    expect(h.key("ArrowDown").taken).toBe(true);
    expect(h.selected()).toBe(names[1]);
    h.key("ArrowUp");
    h.key("ArrowUp");
    expect(h.selected()).toBe(names.at(-1));
    expect(h.written).toEqual([]);
  });

  test("Tab inserts the selection without running it: backspaces, then the text", () => {
    const h = harness();

    h.show("git che");
    const { taken, prevented } = h.key("Tab");

    expect(taken && prevented).toBe(true);
    expect(h.written).toEqual([`${BACKSPACE.repeat(3)}checkout `]);
    expect(h.completion.view().open).toBe(false);
  });

  test("Enter inserts the selection when the typed word differs from it", () => {
    const h = harness();

    h.show("git che");
    h.key("ArrowDown");
    const second = h.selected();

    expect(h.key("Enter").taken).toBe(true);
    expect(h.written).toEqual([`${BACKSPACE.repeat(3)}${second} `]);
    expect(h.written.join("")).not.toContain("\r");
  });

  test("Enter goes to the shell when the word already equals the selection", () => {
    const h = harness();

    h.show("git checkout");
    expect(h.selected()).toBe("checkout");

    expect(h.key("Enter").taken).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.completion.view().open).toBe(false);
  });

  test("Enter and Tab go to the shell when the popup is closed", () => {
    const h = harness();

    h.show("git zzzz");

    expect(h.completion.view().open).toBe(false);
    expect(h.key("Enter").taken).toBe(false);
    expect(h.key("Tab").taken).toBe(false);
  });

  test("Esc closes the popup until the line changes", () => {
    const h = harness();

    h.show("git che");
    expect(h.key("Escape").taken).toBe(true);
    expect(h.completion.view().open).toBe(false);

    h.completion.changed();
    expect(h.completion.view().open).toBe(false);

    h.show("git chec");
    expect(h.completion.view().open).toBe(true);
  });

  test("→ is never captured, so zsh-autosuggestions keeps it", () => {
    const h = harness();

    h.show("git che");

    expect(h.key("ArrowRight").taken).toBe(false);
    expect(h.completion.view().open).toBe(true);
  });

  test("modified keys pass: Shift+Tab, Ctrl+Enter", () => {
    const h = harness();

    h.show("git che");

    expect(h.key("Tab", "keydown", { shiftKey: true }).taken).toBe(false);
    expect(h.key("Enter", "keydown", { ctrlKey: true }).taken).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a taken key's keypress and keyup are taken too, so xterm never sends it", () => {
    const h = harness();

    h.show("git che");
    h.key("ArrowDown");

    expect(h.key("ArrowDown", "keypress").taken).toBe(true);
    expect(h.key("ArrowDown", "keyup").taken).toBe(true);
    expect(h.key("ArrowDown", "keyup").taken).toBe(false);
  });

  test("typing the shell hasn't echoed yet sends Tab and Enter to the shell", () => {
    const h = harness();

    h.show("git statu");
    h.advance(1);
    h.completion.noteInput();

    expect(h.key("Enter").taken).toBe(false);
    expect(h.written).toEqual([]);

    h.show("git che");
    h.advance(1);
    h.completion.noteInput();
    expect(h.key("ArrowDown").taken).toBe(true);
    h.advance(STALE_INPUT_MS);
    expect(h.key("Tab").taken).toBe(true);
  });
});

describe("Host generators", () => {
  test("run only after typing pauses, and a keystroke cancels the pending run", async () => {
    const h = harness({ generators: true });

    h.show("git checkout m");
    h.advance(GENERATOR_DEBOUNCE_MS - 1);
    h.show("git checkout ma");
    h.advance(GENERATOR_DEBOUNCE_MS - 1);
    expect(h.generated).toEqual([]);

    h.advance(1);
    await Bun.sleep(0);
    await Bun.sleep(0);

    expect(h.generated.length).toBeGreaterThan(0);
    expect(h.generated.every((r) => r.cwd.startsWith("/home/me/repo"))).toBe(true);
    expect(h.names()).toContain("main");
  });

  test("don't run without the Host's capability; spec matches still show", () => {
    const h = harness();

    h.show("git che");
    h.advance(GENERATOR_DEBOUNCE_MS * 2);

    expect(h.generated).toEqual([]);
    expect(h.completion.view().open).toBe(true);
  });
});

describe("text", () => {
  test("the reader's code-point cursor maps to UTF-16 past an emoji", () => {
    expect(utf16Index("echo 🚀x", 7)).toBe(8);
  });

  test("accepting erases one backspace per code point typed", () => {
    const line = "cat 🚀";

    const input = acceptInput(line, line.length, {
      name: "🚀.txt",
      displayName: "🚀.txt",
      insertValue: "🚀.txt",
      kind: "file",
      priority: 50,
      score: 1,
      replaceStart: 4,
      replaceEnd: line.length,
    });

    expect(input).toBe(`${BACKSPACE}🚀.txt `);
  });
});
