import { beforeAll, describe, expect, test } from "bun:test";
import {
  createSpecRegistry,
  defaultRegistry,
  preloadSpec,
  type GeneratorRequest,
  type SpecRegistry,
  type Suggestion,
} from "@polaris/command-completion";
import type { PromptReading } from "../prompt/index.ts";
import { createCompletion, GENERATOR_DEBOUNCE_MS } from "./controller.ts";
import { acceptInput, BACKSPACE, codePointLength, utf16Index, wordIsSelection } from "./text.ts";

beforeAll(async () => {
  await preloadSpec("git");
});

interface Timer {
  readonly at: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/** A Terminal's completion over a prompt the test types into, with a clock it advances. */
const harness = (
  options: {
    readonly generators?: boolean;
    readonly registry?: SpecRegistry;
    readonly cwd?: string | null;
  } = {}
) => {
  let reading: PromptReading = { atPrompt: true, line: "", cursor: 0, anchor: { col: 0, row: 0 } };
  let now = 0;
  const timers: Array<Timer> = [];
  const written: Array<string> = [];
  const generated: Array<GeneratorRequest> = [];

  const completion = createCompletion({
    terminalId: "t1",
    registry: options.registry ?? defaultRegistry,
    reading: () => reading,
    write: (text) => written.push(text),
    frame: (fn) => fn(),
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
    cwd: () => (options.cwd === undefined ? "/home/me/repo" : options.cwd),
  });
  completion.setEnabled(true);

  /** The shell drew `line` with the cursor at its end (or at `cursor` code points)… */
  const draw = (line: string, cursor = codePointLength(line)) => {
    reading = { atPrompt: true, line, cursor, anchor: { col: 2 + cursor, row: 3 } };
  };

  /** A command runs: the prompt is gone. */
  const leave = () => {
    reading = { atPrompt: false, line: "", cursor: 0, anchor: null };
    completion.changed();
  };

  /** …and the terminal said so. */
  const show = (line: string, cursor = codePointLength(line)) => {
    draw(line, cursor);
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

  return {
    completion,
    draw,
    show,
    leave,
    key,
    advance,
    written,
    generated,
    names,
    selected,
  };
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

  test("typing the shell hasn't echoed yet sends Tab and Enter to the shell, however long", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("c");
    h.advance(5000);

    expect(h.key("ArrowDown").taken).toBe(true);
    expect(h.key("Tab").taken).toBe(false);
    expect(h.key("Enter").taken).toBe(false);
    expect(h.written).toEqual([]);

    h.show("git chec");
    expect(h.key("Tab").taken).toBe(true);
    expect(h.written).toEqual([`${BACKSPACE.repeat(4)}checkout `]);
  });

  test("a click on a row doesn't edit a line the shell hasn't echoed", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("c");
    h.advance(5000);
    h.completion.accept(0);

    expect(h.written).toEqual([]);
  });

  test("a click doesn't edit when the prompt now reads differently; it recomputes", () => {
    const h = harness();

    h.show("git che");
    h.draw("git ch");
    h.completion.accept(0);

    expect(h.written).toEqual([]);
    expect(h.completion.view().open).toBe(true);

    h.completion.accept(0);
    expect(h.written).toEqual([`${BACKSPACE.repeat(2)}checkout `]);
  });

  test("a click from an old render cannot insert the new occupant of its row", () => {
    const h = harness();
    h.show("git che");
    const rendered = h.completion.view();
    h.show("git sta");
    h.completion.accept(0, rendered);
    expect(h.written).toEqual([]);
    expect(h.key("Tab").taken).toBe(true);
  });

  test("a held Enter that inserted never repeats into the shell", () => {
    const h = harness();

    h.show("git che");

    expect(h.key("Enter").taken).toBe(true);

    h.show("git checkout ");

    expect(h.key("Enter", "keydown", { repeat: true }).taken).toBe(true);
    expect(h.key("Enter", "keyup").taken).toBe(true);
    expect(h.key("Enter").taken).toBe(false);
  });

  test("a held Enter that inserted stays held through other keys until its own keyup", () => {
    const h = harness();

    h.show("git che");
    expect(h.key("Enter").taken).toBe(true);
    h.show("git checkout ");
    expect(h.key("a").taken).toBe(false);
    expect(h.key("a", "keyup").taken).toBe(false);

    expect(h.key("Enter", "keydown", { repeat: true }).taken).toBe(true);
    expect(h.key("Enter", "keydown", { repeat: true }).taken).toBe(true);
    expect(h.key("Enter", "keyup").taken).toBe(true);
    expect(h.key("Enter").taken).toBe(false);
  });

  test("a held Esc that closed stays held through other keys until its own keyup", () => {
    const h = harness();

    h.show("git che");
    expect(h.key("Escape").taken).toBe(true);
    expect(h.key("ArrowLeft").taken).toBe(false);
    expect(h.key("Escape", "keydown", { repeat: true }).taken).toBe(true);
    expect(h.key("Escape", "keyup").taken).toBe(true);
  });

  /** Two keys typed; the shell has echoed only the first. */
  const partlyEchoed = () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("c");
    h.completion.noteInput("k");
    h.show("git chec");

    return h;
  };

  test("Tab doesn't edit while one of two typed keys is still unechoed", () => {
    const h = partlyEchoed();

    expect(h.key("Tab").taken).toBe(false);
    expect(h.written).toEqual([]);

    h.show("git check");
    expect(h.key("Tab").taken).toBe(true);
    expect(h.written).toEqual([`${BACKSPACE.repeat(5)}checkout `]);
  });

  test("a click doesn't edit while one of two typed keys is still unechoed", () => {
    const h = partlyEchoed();

    h.completion.accept(0);
    expect(h.written).toEqual([]);

    h.show("git check");
    h.completion.accept(0);
    expect(h.written).toEqual([`${BACKSPACE.repeat(5)}checkout `]);
  });

  test("a redraw already visible when a key is sent cannot acknowledge that key", () => {
    const h = harness();
    h.show("git che");
    h.draw("git chec");
    h.completion.noteInput("c");
    h.show("git chec");
    h.completion.accept(0);
    expect(h.written).toEqual([]);
  });

  test("a repeated echo prefix cannot prove the c/k/Backspace suffix was consumed", () => {
    const h = harness();

    h.show("git che");

    for (const key of ["c", "k", BACKSPACE]) h.completion.noteInput(key);
    h.show("git chec");
    h.completion.accept(0);
    expect(h.written).toEqual([]);
    expect(h.key("Tab").taken).toBe(false);
  });

  test("a delayed redraw of the old screen cannot witness a fresh key after suspension", () => {
    const h = harness();
    h.show("git che");
    h.completion.noteInput("k");
    h.completion.suspend();
    h.completion.promptBoundary("inputStart", true);
    h.show("git ch");
    h.completion.noteKeystroke();
    h.completion.noteInput("e");
    h.show("git che");
    expect(h.key("Tab").taken).toBe(false);
    expect(h.written).toEqual([]);
  });

  test("a whole command between paints invalidates the old prompt and its pending input", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("\r");

    for (const mark of ["commandStart", "promptStart", "inputStart"] as const)
      h.completion.promptBoundary(mark, true);
    h.show("git che");
    expect(h.key("Tab").taken).toBe(true);
    expect(h.written).toEqual([`${BACKSPACE.repeat(3)}checkout `]);
  });

  test("a redraw in between doesn't count as the echo of the keys typed", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("c");
    h.completion.noteInput("k");
    h.show("");
    h.show("git chec");

    expect(h.key("Tab").taken).toBe(false);
  });

  test("an insert, then typing before the shell echoes it, is followed exactly", () => {
    const h = harness();

    h.show("git che");
    expect(h.key("Tab").taken).toBe(true);
    h.key("Tab", "keyup");
    h.completion.noteInput("-");
    h.completion.noteInput("-");
    h.show("git checkout -");
    expect(h.completion.view().open).toBe(true);
    h.completion.accept(0);
    expect(h.written).toHaveLength(1);

    h.show("git checkout --");
    expect(h.key("Tab").taken).toBe(true);
    expect(h.written).toHaveLength(2);
  });

  test("a control key echoed in the same frame as the next keystroke doesn't wedge the popup", () => {
    const h = harness();

    h.show("git checkoutX");
    h.completion.noteInput("\u0015");
    h.completion.noteInput("g");
    h.show("g");

    for (const char of "it che") h.completion.noteInput(char);
    h.show("git che");

    expect(h.key("Tab").taken).toBe(true);
    expect(h.written).toEqual([`${BACKSPACE.repeat(3)}checkout `]);
  });

  test("a prompt without a submitted line cannot retire a key the shell never echoed", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("(");
    h.show("git che()");
    h.completion.promptBoundary("commandStart", true);
    h.leave();
    h.completion.promptBoundary("inputStart", true);
    h.show("git che");

    expect(h.key("Tab").taken).toBe(false);
  });

  test("mid-word, nothing is offered: accepting would leave the rest of the word", () => {
    const h = harness();

    h.show("git checkoutX", 12);

    expect(h.completion.view().open).toBe(false);
    expect(h.key("Tab").taken).toBe(false);
    expect(h.written).toEqual([]);
  });
});

describe("lazy specs", () => {
  test("a spec chunk that fails to load is not retried in a loop", async () => {
    const real = createSpecRegistry({
      broken: async () => {
        throw new Error("chunk failed");
      },
    });

    let loads = 0;

    // A looping controller would starve the event loop; stop answering after 100 loads.
    const registry: SpecRegistry = {
      ...real,
      load: (command) => (++loads > 100 ? new Promise(() => undefined) : real.load(command)),
    };

    const h = harness({ registry });

    h.show("broken ar");
    await Bun.sleep(0);

    expect(loads).toBe(1);
    expect(h.completion.view().open).toBe(false);
  });
});

describe("Host generators", () => {
  test("background output at a signed prompt cannot start a Host generator", async () => {
    const h = harness({ generators: true });
    h.completion.promptBoundary("inputStart", true);
    h.show("git checkout m");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    expect(h.generated).toEqual([]);
  });

  test("run only after typing pauses, and a keystroke cancels the pending run", async () => {
    const h = harness({ generators: true });

    h.completion.promptBoundary("inputStart", true);
    h.completion.noteKeystroke();
    h.completion.noteInput("git checkout m");
    h.show("git checkout m");
    h.advance(GENERATOR_DEBOUNCE_MS - 1);
    h.completion.noteKeystroke();
    h.completion.noteInput("a");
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

  test("a keystroke added to a background line cannot authorize that line", async () => {
    const h = harness({ generators: true });
    h.completion.promptBoundary("inputStart", true);
    h.draw("git checkout ");
    h.completion.noteKeystroke();
    h.completion.noteInput("m");
    h.show("git checkout m");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    expect(h.generated).toEqual([]);
  });

  test("a change after debounce but before spec resolution does not reach the Host", async () => {
    const h = harness({ generators: true });
    h.completion.promptBoundary("inputStart", true);
    h.completion.noteKeystroke();
    h.completion.noteInput("git checkout m");
    h.show("git checkout m");
    h.advance(GENERATOR_DEBOUNCE_MS);
    h.draw("git checkout ma");
    await Bun.sleep(0);
    expect(h.generated).toEqual([]);
  });

  test("don't run while the cwd is unknown, after a command; spec matches still show", async () => {
    const h = harness({ generators: true, cwd: null });

    h.completion.promptBoundary("inputStart", true);
    h.completion.noteKeystroke();
    h.completion.noteInput("git checkout m");
    h.show("git checkout m");
    h.advance(GENERATOR_DEBOUNCE_MS * 2);
    await Bun.sleep(0);

    expect(h.generated).toEqual([]);
  });

  test("don't run without the Host's capability; spec matches still show", () => {
    const h = harness();

    h.show("git che");
    h.advance(GENERATOR_DEBOUNCE_MS * 2);

    expect(h.generated).toEqual([]);
    expect(h.completion.view().open).toBe(true);
  });
});

const suggestion = (insertValue: string, replaceStart: number, replaceEnd: number): Suggestion => ({
  name: insertValue,
  displayName: insertValue,
  insertValue,
  kind: "file",
  priority: 50,
  score: 1,
  replaceStart,
  replaceEnd,
});

describe("text", () => {
  test("Enter is the shell's only when the whole replaced span equals the selection", () => {
    expect(wordIsSelection("git checkoutX", 12, suggestion("checkout", 4, 13))).toBe(false);
    expect(wordIsSelection("git checkout", 12, suggestion("checkout", 4, 12))).toBe(true);
  });

  test("a word inside an open quote gets no separator", () => {
    expect(acceptInput('ls "no"', 6, suggestion("notes.txt", 4, 6))).toBe(
      `${BACKSPACE.repeat(2)}notes.txt`
    );
    expect(acceptInput("ls no", 5, suggestion("notes.txt", 3, 5))).toBe(
      `${BACKSPACE.repeat(2)}notes.txt `
    );
  });

  test("the reader's code-point cursor maps to UTF-16 past an emoji", () => {
    expect(utf16Index("echo 🚀x", 7)).toBe(8);
  });

  test("accepting erases one backspace per code point typed", () => {
    const line = "cat 🚀";

    const input = acceptInput(line, line.length, suggestion("🚀.txt", 4, line.length));

    expect(input).toBe(`${BACKSPACE}🚀.txt `);
  });
});
