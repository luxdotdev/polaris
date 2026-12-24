import { beforeAll, describe, expect, test } from "bun:test";
import { defaultRegistry, preloadSpec, type GeneratorRequest } from "@polaris/command-completion";
import { decodeShellAcceptRequest } from "@polaris/protocol";
import type { PromptReading } from "../prompt/index.ts";
import { createCompletion, GENERATOR_DEBOUNCE_MS } from "./controller.ts";
import { codePointLength } from "./text.ts";

beforeAll(async () => {
  await preloadSpec("git");
});

const NONCE = "0123456789abcdef0123456789abcdef";

interface Timer {
  readonly at: number;
  readonly fn: () => void;
  cancelled: boolean;
}

const harness = () => {
  let reading: PromptReading = { atPrompt: true, line: "", cursor: 0, anchor: { col: 0, row: 0 } };
  let now = 0;
  const timers: Array<Timer> = [];
  const written: Array<string> = [];
  const generated: Array<GeneratorRequest> = [];

  const completion = createCompletion({
    terminalId: "t-authorship",
    registry: defaultRegistry,
    reading: () => reading,
    nonce: () => NONCE,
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
    runGenerator: async (request) => {
      generated.push(request);

      return { stdout: "main\nmaster\n", exitCode: 0, truncated: false, cached: false };
    },
    cwd: () => "/home/me/repo",
  });
  completion.setEnabled(true);
  completion.announceAccept();

  const show = (line: string, cursor = codePointLength(line)) => {
    reading = { atPrompt: true, line, cursor, anchor: { col: 2 + cursor, row: 3 } };
    completion.changed();
  };

  const prompt = (signed = true) => {
    completion.promptBoundary("commandStart", signed);
    completion.announceAccept();
    completion.promptBoundary("promptStart", signed);
    completion.promptBoundary("inputStart", signed);
    show("");
  };

  /** Changes the drawn line without a frame, as a reading taken first by noteInput sees it. */
  const draw = (line: string, cursor = codePointLength(line)) => {
    reading = { atPrompt: true, line, cursor, anchor: { col: 2 + cursor, row: 3 } };
  };

  /** Keys typed but not echoed yet. */
  const keys = (data: ReadonlyArray<string>) => {
    for (const k of data) {
      completion.noteKeystroke();
      completion.noteInput(k);
    }
  };

  /** Data with no key behind it: a paste, which never runs through onKey. */
  const paste = (text: string) => completion.noteInput(`\x1b[200~${text}\x1b[201~`);

  const type = (data: string, echo: string) => {
    completion.noteKeystroke();
    completion.noteInput(data);
    show(echo);
  };

  const settle = async () => {
    advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    await Bun.sleep(0);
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

  const advance = (ms: number) => {
    now += ms;

    for (const timer of timers.splice(0))
      if (timer.at > now) timers.push(timer);
      else if (!timer.cancelled) timer.fn();
  };

  return {
    completion,
    show,
    draw,
    keys,
    paste,
    prompt,
    type,
    settle,
    key,
    advance,
    written,
    generated,
    names: () => completion.view().items.map((i) => i.name),
  };
};

describe("authorship across redraws and V-174 bounds", () => {
  test.each(["bash5", "fish3", "fish3-b-only"] as const)(
    "accept redraw (%s) keeps Host generators enabled for subsequent typing",
    async (mode) => {
      const h = harness();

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
    const h = harness();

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

  /** An accept the shell hasn't applied when an authenticated new prompt begins (V-192). */
  const abandonedAccept = async () => {
    const h = harness();

    h.prompt();
    h.type("git checkout ma", "git checkout ma");
    await h.settle();
    expect(h.key("Tab").taken).toBe(true);
    h.generated.length = 0;

    return h;
  };

  const newPrompt = (h: ReturnType<typeof harness>) => {
    h.completion.promptBoundary("promptStart", true);
    h.completion.promptBoundary("inputStart", true);
  };

  test.each([
    ["the typed line", "git checkout ma"],
    ["the accepted line", "git checkout main "],
  ])("%s painted on an empty new prompt isn't the user's (V-192)", async (_, painted) => {
    const h = await abandonedAccept();

    newPrompt(h);
    h.show("");
    h.show(painted);
    h.type("x", `${painted}x`);
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("Ctrl+G voids a pending accept, even when the next prompt shows its text at once (V-192)", async () => {
    const h = await abandonedAccept();

    h.keys(["\x07"]);
    newPrompt(h);
    h.show("git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("what the user types on that new prompt is theirs", async () => {
    const h = await abandonedAccept();

    newPrompt(h);
    h.show("");
    h.type("git checkout m", "git checkout m");
    await h.settle();

    expect(h.names()).toContain("main");
  });

  /** An accept cancelled by Ctrl+C before its redraw, then the shell's next prompt. */
  const cancelledAccept = () => {
    const h = harness();

    h.prompt();
    h.type("git che", "git che");
    expect(h.key("Tab").taken).toBe(true);
    h.keys(["\x03"]);
    h.completion.announceAccept();
    h.completion.promptBoundary("promptStart", true);
    h.completion.promptBoundary("inputStart", true);
    h.show("");

    return h;
  };

  test("Ctrl+C after an accept: its text printed at the next prompt isn't the user's", async () => {
    const h = cancelledAccept();

    h.show("git checkout ");
    h.type("m", "git checkout m");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("Ctrl+C after an accept: what the user types at the next prompt is theirs", async () => {
    const h = cancelledAccept();

    h.type("git checkout ma", "git checkout ma");
    await h.settle();

    expect(h.names()).toContain("main");
  });

  test("no-op keys on an empty prompt leave no credit for later background output (V-174)", async () => {
    for (const seq of ["\x7f", "\x1b[C", "\x1b[D", "\x1b[3~"]) {
      const h = harness();

      h.prompt();
      h.completion.noteKeystroke();
      h.completion.noteInput(seq);
      h.show("git checkout ma");
      h.advance(GENERATOR_DEBOUNCE_MS);
      await Bun.sleep(0);
      await Bun.sleep(0);

      expect(h.generated).toEqual([]);
    }
  });

  test("a multi-key typing burst in one frame leaves no surplus credit for background output (V-174)", async () => {
    const h = harness();

    h.prompt();
    h.completion.noteKeystroke();
    h.completion.noteInput("l");
    h.completion.noteKeystroke();
    h.completion.noteInput("s");
    h.show("ls");

    // Background output overwrites the prompt after the burst already echoed.
    h.show("git checkout ma");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    await Bun.sleep(0);

    expect(h.generated).toEqual([]);
  });

  test("background output during an accept redraw window cannot authorize Host generators (V-174)", async () => {
    const h = harness();

    h.prompt();
    h.completion.noteKeystroke();
    h.completion.noteInput("git che");
    h.show("git che");
    expect(h.key("Tab").taken).toBe(true);

    // Shell redraws prompt marks, then background output writes an unrelated line.
    h.completion.promptBoundary("promptStart", true);
    h.completion.promptBoundary("inputStart", true);
    h.show("git checkout ma");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    await Bun.sleep(0);

    expect(h.generated).toEqual([]);
  });

  test("a no-op Backspace on an empty prompt followed by real typing still allows Host generators", async () => {
    const h = harness();

    h.prompt();
    h.completion.noteKeystroke();
    h.completion.noteInput("\x7f");
    h.completion.noteKeystroke();
    h.completion.noteInput("git checkout ma");
    h.show("git checkout ma");
    h.advance(GENERATOR_DEBOUNCE_MS);
    await Bun.sleep(0);
    await Bun.sleep(0);

    expect(h.generated.length).toBeGreaterThan(0);
  });

  test("Enter and Tab never leak to the PTY when a frame is pending (V-176)", () => {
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

describe("authorship restarts on an emptied signed prompt", () => {
  test("after ↑ recall, emptying the line and typing runs Host generators", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log --oneline");
    h.type("\x15", "");
    h.type("git checkout ma", "git checkout ma");
    await h.settle();

    expect(h.generated.length).toBeGreaterThan(0);
    expect(h.names()).toContain("main");
  });

  test("keys typed before the emptied line echoes still count as the user's", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log --oneline");
    h.completion.noteKeystroke();
    h.completion.noteInput("\x15");

    for (const ch of "git checkout ma") {
      h.completion.noteKeystroke();
      h.completion.noteInput(ch);
    }

    h.show("");
    h.show("git checkout ma");
    await h.settle();

    expect(h.names()).toContain("main");
  });

  test("an emptied unsigned prompt stays fail-closed", async () => {
    const h = harness();

    h.prompt(false);
    h.type("\x1b[A", "git log --oneline");
    h.type("\x15", "");
    h.type("git checkout ma", "git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("background text on an emptied signed prompt stays fail-closed", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log --oneline");
    h.type("\x15", "");
    h.show("git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("text that lands on an emptied signed prompt before the first key stays fail-closed", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log --oneline");
    h.type("\x15", "");
    h.show("git checkout m");
    h.type("a", "git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });
});

describe("only the user's own keys restart authorship (ADR 0144, E5)", () => {
  test("V-185: output that blanks a typed line doesn't restart it", async () => {
    const h = harness();

    h.prompt();
    h.type("echo ", "echo ");
    h.show("");
    h.type("git checkout m", "git checkout m");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("V-185: output that blanks a recalled line doesn't replay keys typed before it", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "rm -rf build");
    h.keys("git checkout m".split(""));
    h.show("");
    h.show("git checkout m");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("V-187 (1): painted text cleared by output gives typed keys no credit", async () => {
    const h = harness();

    h.prompt();
    h.show("echo ");
    h.keys("git checkout ma".split(""));
    h.show("");
    h.show("git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test.each([
    ["after the line blanks", ["", "git checkout m"]],
    ["at once", ["git checkout m"]],
  ] as const)(
    "V-187 (2): an accept cancelled by Ctrl+C never matches output %s",
    async (_, echoes) => {
      const h = harness();

      h.prompt();
      h.type("git che", "git che");
      expect(h.key("Tab").taken).toBe(true);
      h.keys(["m", "\x03"]);

      for (const echo of echoes) h.show(echo);
      await h.settle();

      expect(h.generated).toEqual([]);
    }
  );

  test.each([
    ["a second Ctrl+U", "git log", 7, ["\x15", "\x15"]],
    ["zsh's kill-whole-line mid-line", "git log", 3, ["\x15"]],
  ] as const)(
    "V-187 (3): %s leaves no credit for a later paste",
    async (_name, recalled, cursor, clear) => {
      const h = harness();

      h.prompt();
      h.completion.noteKeystroke();
      h.completion.noteInput("\x1b[A");
      h.show(recalled, cursor);
      h.keys(clear);
      h.show("");
      h.paste("git checkout ma");
      h.show("git checkout ma");
      await h.settle();

      expect(h.generated).toEqual([]);
    }
  );

  test("V-188: a paste after Ctrl+U, before the empty line echoes, earns no credit", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log");
    h.keys(["\x15"]);
    h.paste("git checkout ma");
    h.show("");
    h.show("git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("V-188: a paste with no key on a dirty prompt earns no credit when the line empties", async () => {
    const h = harness();

    h.prompt();
    h.show("x");
    h.paste("git checkout ma");
    h.show("");
    h.show("git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("V-186: a paste replayed from an emptied recalled line earns no credit", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "rm -rf build");
    h.paste("git checkout m");
    h.show("");
    h.show("git checkout m");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  const typedBefore: ReadonlyArray<[string, ReadonlyArray<readonly [string, string]>]> = [
    ["a fresh prompt", []],
    [
      "a recalled line emptied by Ctrl+U",
      [
        ["\x1b[A", "git log"],
        ["\x15", ""],
      ],
    ],
    [
      "a typed line erased by Backspace",
      [
        ["a", "a"],
        ["\x7f", ""],
      ],
    ],
  ];

  test.each(typedBefore)("a paste on %s earns no credit", async (_name, steps) => {
    const h = harness();

    h.prompt();

    for (const [data, echo] of steps) h.type(data, echo);
    h.paste("git checkout ma");
    h.show("git checkout ma");
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("the first key typed as the emptied line is read still counts as the user's", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log");
    h.keys(["\x15"]);
    h.draw("");
    let line = "";

    for (const ch of "git checkout ma") h.type(ch, (line += ch));
    await h.settle();

    expect(h.names()).toContain("main");
  });

  test("keys typed with Ctrl+U before any echo replay from the empty line", async () => {
    const h = harness();

    h.prompt();
    h.type("\x1b[A", "git log");
    h.keys(["\x15", ..."git checkout ma".split("")]);
    h.show("git checkout ma");
    await h.settle();

    expect(h.names()).toContain("main");
  });
});

describe("a paste drops credit; only restart() empties the line (ADR 0144, E5)", () => {
  const P = "git checkout ma";

  test.each([
    ["Ctrl+W", "\x17"],
    ["Alt+Backspace", "\x1b\x7f"],
  ])("V-189: a space erased by %s leaves no credit for a paste", async (_name, erase) => {
    const h = harness();

    h.prompt();
    h.type(" ", " ");
    h.type(erase, "");
    h.paste(P);
    h.show(P);
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test.each([
    ["typing", (h: ReturnType<typeof harness>) => h.type(P, P)],
    ["a paste", (h: ReturnType<typeof harness>) => (h.paste(P), h.show(P))],
  ])(
    "V-189, V-186: output blanking a line after Ctrl+W gives %s no credit",
    async (_name, then) => {
      const h = harness();

      h.prompt();
      h.type("echo foo", "echo foo");
      h.type("\x17", "");
      then(h);
      await h.settle();

      expect(h.generated).toEqual([]);
    }
  );

  test.each([
    ["a typed key after it, echoed through ''", ["a"], ["", P]],
    ["a typed key after it, echoed at once", ["a"], [P]],
    ["a typo and Backspace after it", ["x", "\x7f"], ["", P]],
  ] as const)("V-190: a paste after Ctrl+U with %s earns no credit", async (_n, after, echoes) => {
    const h = harness();

    h.prompt();
    h.type("a", "a");
    h.keys(["\x15"]);
    h.paste(after.length === 1 ? "git checkout m" : P);
    h.keys(after);

    for (const echo of echoes) h.show(echo);
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test("a paste after typed keys on a fresh prompt earns no credit", async () => {
    const h = harness();

    h.prompt();
    h.type("git ", "git ");
    h.paste("checkout ma");
    h.show(P);
    await h.settle();

    expect(h.generated).toEqual([]);
  });

  test.each([
    ["Backspace", "echo  ", 1, "\x7f"],
    ["Delete", "echo  ", 0, "\x1b[3~"],
    ["Ctrl+W", "echo foo", 3, "\x17"],
  ] as const)(
    "V-191: %s on a line output repainted doesn't restart it",
    async (_name, typed, cursor, erase) => {
      const h = harness();

      h.prompt();
      h.type(typed, typed);
      h.show(cursor === 3 ? "foo" : "a", cursor);
      h.type(erase, "");
      h.type(P, P);
      await h.settle();

      expect(h.generated).toEqual([]);
    }
  );

  test.each([
    ["a typed line on a fresh prompt", []],
    [
      "a typed word emptied by Ctrl+W",
      [
        ["foo", "foo"],
        ["\x17", ""],
      ],
    ],
    [
      "a space emptied by Ctrl+W",
      [
        [" ", " "],
        ["\x17", ""],
      ],
    ],
    [
      "↑ recall emptied by Ctrl+U",
      [
        ["\x1b[A", "git log"],
        ["\x15", ""],
      ],
    ],
    ["a terminal report with no key", [["g", "g"]]],
  ] as const)("%s, then typing, runs Host generators", async (name, steps) => {
    const h = harness();

    h.prompt();

    for (const [data, echo] of steps) h.type(data, echo);
    let line = name.startsWith("a terminal report") ? "g" : "";

    // A focus report, which reaches onData without onKey, edits nothing on the line.
    if (line !== "") h.completion.noteInput("\x1b[I");

    for (const ch of line === "" ? P : P.slice(1)) h.type(ch, (line += ch));
    await h.settle();

    expect(h.names()).toContain("main");
  });
});
