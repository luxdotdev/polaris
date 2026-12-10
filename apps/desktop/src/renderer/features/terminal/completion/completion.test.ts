import { beforeAll, describe, expect, test } from "bun:test";
import {
  createSpecRegistry,
  defaultRegistry,
  preloadSpec,
  type GeneratorRequest,
  type SpecRegistry,
  type Suggestion,
} from "@polaris/command-completion";
import {
  applyShellAcceptRequest,
  decodeShellAcceptRequest,
  SHELL_ACCEPT_INTRODUCER,
  type ShellAcceptRequest,
} from "@polaris/protocol";
import type { PromptReading } from "../prompt/index.ts";
import { createCompletion, GENERATOR_DEBOUNCE_MS } from "./controller.ts";
import { acceptRequestsOf, codePointLength, utf16Index, wordIsSelection } from "./text.ts";

beforeAll(async () => {
  await preloadSpec("git");
});

const NONCE = "0123456789abcdef0123456789abcdef";

interface Timer {
  readonly at: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/**
 * A Terminal's completion over a prompt the test types into, with a clock it advances.
 * By default the Terminal has a nonce and its prompt announced the accept binding.
 */
const harness = (
  options: {
    readonly generators?: boolean;
    readonly registry?: SpecRegistry;
    readonly cwd?: string | null;
    readonly nonce?: string | undefined;
    readonly announced?: boolean;
  } = {}
) => {
  let reading: PromptReading = { atPrompt: true, line: "", cursor: 0, anchor: { col: 0, row: 0 } };
  let now = 0;
  const timers: Array<Timer> = [];
  const written: Array<string> = [];
  const generated: Array<GeneratorRequest> = [];
  const nonce = "nonce" in options ? options.nonce : NONCE;

  const completion = createCompletion({
    terminalId: "t1",
    registry: options.registry ?? defaultRegistry,
    reading: () => reading,
    nonce: () => nonce,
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

  if (options.announced !== false) completion.announceAccept();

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

  /** A new prompt that announced the binding, as zsh with Shell Integration draws one. */
  const prompt = () => {
    completion.promptBoundary("commandStart", true);
    completion.announceAccept();
    completion.promptBoundary("promptStart", true);
    completion.promptBoundary("inputStart", true);
    show("");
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

  /** Each write decoded with the Terminal's nonce; a write that isn't a request fails here. */
  const requests = () =>
    written.map((bytes) => {
      const request = decodeShellAcceptRequest(bytes, NONCE);

      if (request === null) throw new Error(`not an accept request: ${JSON.stringify(bytes)}`);

      return request;
    });

  const names = () => completion.view().items.map((i) => i.name);
  const selected = () => completion.view().items[completion.view().selected]?.name;

  return {
    completion,
    draw,
    show,
    leave,
    prompt,
    key,
    advance,
    written,
    requests,
    generated,
    names,
    selected,
  };
};

/** What the shell's line becomes after `request`, from the reference every shell follows. */
const applied = (request: ShellAcceptRequest, before: string, after = "") => {
  const line = applyShellAcceptRequest(request, { before, after });

  return line === null ? null : line.before + line.after;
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

describe("accepting writes one accept request (ADR 0143)", () => {
  test("Tab: the request replaces the line before the cursor, with a separator", () => {
    const h = harness();

    h.show("git che");
    const { taken, prevented } = h.key("Tab");

    expect(taken && prevented).toBe(true);
    expect(h.written).toHaveLength(1);
    expect(h.written[0]?.startsWith(SHELL_ACCEPT_INTRODUCER)).toBe(true);
    expect(h.requests()).toEqual([
      { expected: "git che", replacement: "git checkout", separator: true },
    ]);
    expect(applied(h.requests()[0]!, "git che")).toBe("git checkout ");
    expect(h.completion.view().open).toBe(false);
  });

  test("Enter: the same request, and no carriage return reaches the PTY", () => {
    const h = harness();

    h.show("git che");
    h.key("ArrowDown");
    const second = h.selected();

    expect(h.key("Enter").taken).toBe(true);
    expect(h.requests()).toEqual([
      { expected: "git che", replacement: `git ${second}`, separator: true },
    ]);
    expect(h.written.join("")).not.toMatch(/[\r\n]/u);
  });

  test("a click on a row sends that row's request", () => {
    const h = harness();

    h.show("git che");
    const third = h.names()[2];

    expect(h.completion.accept(2)).toBe(true);
    expect(h.requests()).toEqual([
      { expected: "git che", replacement: `git ${third}`, separator: true },
    ]);
  });

  test("the expected text is the prompt as it reads now, not as it was computed", () => {
    const h = harness();

    h.show("git che");
    h.draw("git ch");
    expect(h.completion.accept(0)).toBe(false);
    expect(h.written).toEqual([]);

    h.completion.accept(0);
    expect(h.requests()).toEqual([
      { expected: "git ch", replacement: "git checkout", separator: true },
    ]);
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

  test("a line too long for one request narrows the expected text to the word", () => {
    const h = harness();
    const line = `echo ${"x".repeat(600)}; git che`;

    h.show(line);
    expect(h.key("Tab").taken).toBe(true);
    expect(h.requests()).toEqual([{ expected: "che", replacement: "checkout", separator: true }]);
  });

  test("Enter and Tab never leak to the PTY when a frame is pending", () => {
    let reading: PromptReading = {
      atPrompt: true,
      line: "git che",
      cursor: 7,
      anchor: { col: 9, row: 3 },
    };

    const frames: Array<() => void> = [];
    const written: Array<string> = [];

    const completion = createCompletion({
      terminalId: "t-pending-frame",
      reading: () => reading,
      nonce: () => NONCE,
      write: (text) => written.push(text),
      frame: (fn) => frames.push(fn),
      setTimer: () => () => undefined,
    });

    const flush = () => {
      for (const fn of frames.splice(0)) fn();
    };

    const key = (k: string) => {
      let prevented = false;

      const taken = completion.handleKey({
        key: k,
        type: "keydown",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault: () => {
          prevented = true;
        },
      });

      return { taken, prevented };
    };

    completion.setEnabled(true);
    completion.announceAccept();
    completion.changed();
    flush();
    expect(completion.view().open).toBe(true);

    // A scroll/no-op queues a frame while the reading still matches: flush and accept.
    completion.changed();
    expect(frames).toHaveLength(1);
    expect(key("Enter")).toEqual({ taken: true, prevented: true });
    expect(written).toHaveLength(1);
    expect(decodeShellAcceptRequest(written[0]!, NONCE)).toEqual({
      expected: "git che",
      replacement: "git checkout",
      separator: true,
    });

    // Stale queued callback must not resurrect or double-run anything.
    flush();
    expect(completion.view().open).toBe(false);

    // An echo changes the line while a frame is pending: swallow the key and refresh.
    reading = { atPrompt: true, line: "git chec", cursor: 8, anchor: { col: 10, row: 3 } };
    completion.changed();
    flush();
    expect(completion.view().open).toBe(true);

    reading = { atPrompt: true, line: "git ch", cursor: 6, anchor: { col: 8, row: 3 } };
    completion.changed();
    expect(frames).toHaveLength(1);
    expect(key("Enter")).toEqual({ taken: true, prevented: true });
    expect(written).toHaveLength(1);
    expect(completion.view().open).toBe(true);

    // Same for Tab when a pending frame's reading changed.
    reading = { atPrompt: true, line: "git che", cursor: 7, anchor: { col: 9, row: 3 } };
    completion.changed();
    expect(key("Tab")).toEqual({ taken: true, prevented: true });
    expect(written).toHaveLength(1);
    expect(completion.view().open).toBe(true);
  });
});

describe("the window for accept requests", () => {
  const legacyKeys = (h: ReturnType<typeof harness>) => {
    expect(h.completion.view().keys).toBe("none");
    expect(h.key("Tab").taken).toBe(false);
    h.show("git che");
    expect(h.completion.accept(0)).toBe(false);
    expect(h.written).toEqual([]);
  };

  test("without a nonce (an older Daemon) the popup shows; Tab, Enter and a click do nothing", () => {
    const h = harness({ nonce: undefined });

    h.show("git che");
    expect(h.completion.view().open).toBe(true);
    expect(h.key("Enter").taken).toBe(false);
    legacyKeys(h);
  });

  test("a prompt that didn't announce the binding passes Tab and Enter to the shell", () => {
    const h = harness({ announced: false });

    h.show("git che");
    expect(h.completion.view().open).toBe(true);
    legacyKeys(h);
  });

  test("an authenticated 133;C closes the popup and the window until the next announcement", () => {
    const h = harness();

    h.show("git che");
    h.completion.promptBoundary("commandStart", true);
    expect(h.completion.view().open).toBe(false);
    h.completion.promptBoundary("inputStart", true);
    h.show("git che");
    legacyKeys(h);

    h.prompt();
    h.show("git che");
    expect(h.key("Tab").taken).toBe(true);
    expect(h.requests()).toHaveLength(1);
  });

  test("an unauthenticated 133;C closes them too", () => {
    const h = harness();

    h.show("git che");
    h.completion.promptBoundary("commandStart");
    expect(h.completion.view().open).toBe(false);
    h.completion.promptBoundary("inputStart", true);
    h.show("git che");
    legacyKeys(h);
  });

  test("an Enter that goes to the shell closes the popup and the window", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("\r");
    expect(h.completion.view().open).toBe(false);
    // The same prompt redrawn without a new announcement, e.g. a continuation line.
    h.completion.promptBoundary("inputStart", true);
    h.show("git che");
    legacyKeys(h);
  });

  test("a paste holding a newline counts as an Enter", () => {
    const h = harness();

    h.show("git che");
    h.completion.noteInput("ls\ngit che");
    h.completion.promptBoundary("inputStart", true);
    h.show("git che");
    legacyKeys(h);
  });

  test("an announcement replayed after a reattach doesn't count until the replay is parsed", () => {
    let live = false;

    const completion = createCompletion({
      terminalId: "t1",
      reading: () => ({ atPrompt: true, line: "git che", cursor: 7, anchor: { col: 9, row: 0 } }),
      nonce: () => NONCE,
      canStartPrompt: () => live,
      write: () => {
        throw new Error("no request may be written");
      },
      frame: (fn) => fn(),
      setTimer: () => () => undefined,
    });

    completion.setEnabled(true);
    completion.suspend();
    completion.announceAccept();
    completion.promptBoundary("inputStart", true);
    completion.changed();
    expect(completion.view().open).toBe(true);
    expect(completion.accept(0)).toBe(false);

    live = true;
    completion.announceAccept();
    expect(completion.view().keys).toBe("tabOrEnter");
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
    expect(h.written).toHaveLength(1);
  });

  test("a held Esc that closed stays held through other keys until its own keyup", () => {
    const h = harness();

    h.show("git che");
    expect(h.key("Escape").taken).toBe(true);
    expect(h.key("ArrowLeft").taken).toBe(false);
    expect(h.key("Escape", "keydown", { repeat: true }).taken).toBe(true);
    expect(h.key("Escape", "keyup").taken).toBe(true);
  });

  test("mid-word, nothing is offered: accepting would leave the rest of the word", () => {
    const h = harness();

    h.show("git checkoutX", 12);

    expect(h.completion.view().open).toBe(false);
    expect(h.key("Tab").taken).toBe(false);
    expect(h.written).toEqual([]);
  });
});

/**
 * RE6's scenarios: the screen and the shell's line disagree. The Desktop App writes only
 * accept requests, and the shell (by the reference rules) edits only when its line matches.
 */
describe("a screen out of step with the shell never yields a Desktop-computed edit", () => {
  const scenarios = [
    // ↑ recalled a longer command the screen hasn't redrawn yet.
    { name: "↑ history recall", screen: "git che", shell: "git cherry-pick main" },
    // Tab went to the shell (popup closed) and zsh expanded the word.
    { name: "the shell's own Tab", screen: "git che", shell: "git checkout " },
    // Ctrl+Y yanked text the screen doesn't show yet.
    { name: "Ctrl+Y yank", screen: "git che", shell: "git cheap-trick" },
    // A reattached Terminal whose typeahead reached the shell but not the replay.
    { name: "reattach with typeahead", screen: "git che", shell: "git chek" },
  ];

  for (const { name, screen, shell } of scenarios)
    test(name, () => {
      const h = harness();

      h.show(screen);
      h.key("Tab");
      h.completion.accept(0);

      for (const request of h.requests()) expect(applied(request, shell)).toBeNull();
      expect(h.requests().length).toBeGreaterThan(0);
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

  test.each(["bash5", "fish3", "fish3-b-only"] as const)(
    "accept redraw (%s) keeps Host generators enabled for subsequent typing",
    async (mode) => {
      const h = harness({ generators: true });

      h.prompt();
      h.completion.noteKeystroke();
      h.completion.noteInput("git che");
      h.show("git che");
      expect(h.key("Tab").taken).toBe(true);

      // Simulate an erase chunk before the shell re-emits its prompt marks.
      h.show("");

      if (mode === "fish3") h.completion.announceAccept();

      if (mode !== "fish3-b-only") h.completion.promptBoundary("promptStart", true);
      h.completion.promptBoundary("inputStart", true);
      h.show("git checkout ");

      h.completion.noteKeystroke();
      h.completion.noteInput("m");
      h.show("git checkout m");
      h.completion.noteKeystroke();
      h.completion.noteInput("a");
      h.show("git checkout ma");
      h.advance(GENERATOR_DEBOUNCE_MS);
      await Bun.sleep(0);
      await Bun.sleep(0);

      expect(h.generated.length).toBeGreaterThan(0);
      expect(h.names()).toContain("main");
    }
  );

  test("accepting a background-written line and redrawing still blocks Host generators", async () => {
    const h = harness({ generators: true });

    h.prompt();
    h.show("git che");
    expect(h.key("Tab").taken).toBe(true);
    h.completion.promptBoundary("promptStart", true);
    h.completion.promptBoundary("inputStart", true);
    h.show("git checkout ");

    h.completion.noteKeystroke();
    h.completion.noteInput("ma");
    h.show("git checkout ma");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    await Bun.sleep(0);

    expect(h.generated).toEqual([]);
  });

  test("Ctrl+C after an accept resets authorship before the next prompt", async () => {
    const h = harness({ generators: true });

    h.prompt();
    h.completion.noteKeystroke();
    h.completion.noteInput("git che");
    h.show("git che");
    expect(h.key("Tab").taken).toBe(true);

    h.completion.noteInput("\x03");
    h.completion.announceAccept();
    h.completion.promptBoundary("promptStart", true);
    h.completion.promptBoundary("inputStart", true);
    h.show("git checkout ma");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    await Bun.sleep(0);

    expect(h.generated).toEqual([]);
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
    expect(acceptRequestsOf('ls "no', 6, suggestion("notes.txt", 4, 6))[0]).toEqual({
      expected: 'ls "no',
      replacement: 'ls "notes.txt',
      separator: false,
    });
    expect(acceptRequestsOf("ls no", 5, suggestion("notes.txt", 3, 5))[0]?.separator).toBe(true);
  });

  test("an empty word's narrow request reaches back one code point, past an emoji", () => {
    expect(acceptRequestsOf("cat 🚀", 6, suggestion("x", 6, 6)).at(-1)).toEqual({
      expected: "🚀",
      replacement: "🚀x",
      separator: true,
    });
  });

  test("the reader's code-point cursor maps to UTF-16 past an emoji", () => {
    expect(utf16Index("echo 🚀x", 7)).toBe(8);
  });
});
