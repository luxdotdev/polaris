import { expect, test } from "bun:test";
import { createSpecRegistry } from "@polaris/command-completion";
import fc from "fast-check";
import type { PromptReading } from "../prompt/index.ts";
import { createCompletion } from "./controller.ts";
import { createPromptRecovery } from "./recovery.ts";

const registry = createSpecRegistry({});

registry.register("cmd", {
  name: "cmd",
  subcommands: [{ name: "check" }, { name: "cherry" }, { name: "cook" }],
});

interface Caret {
  line: string;
  cursor: number;
}

const initial = { line: "cmd c", cursor: 5 };

const del = "\x7f";

const left = "\x1b[D";

const right = "\x1b[C";

const ctrlC = "\x03";

const ctrlU = "\x15";

const ctrlBackslash = "\x1c";

/** A line editor on code points, independent of the popup's UTF-16 replacement calculations. */
function apply({ line, cursor }: Caret, bytes: string): Caret {
  const chars = Array.from(line);

  if (bytes === ctrlC || bytes === ctrlBackslash || bytes === "\r") return { line: "", cursor: 0 };

  if (bytes === ctrlU) return { line: chars.slice(cursor).join(""), cursor: 0 };

  if (bytes === left) return { line, cursor: Math.max(0, cursor - 1) };

  if (bytes === right) return { line, cursor: Math.min(chars.length, cursor + 1) };

  for (const char of bytes) {
    if (char === del) {
      if (cursor > 0) chars.splice(--cursor, 1);
    } else if (char !== "\t" && char !== "\x1b") {
      chars.splice(cursor++, 0, char);
    }
  }

  return { line: chars.join(""), cursor };
}

/** Independently replace the shell word left of the cursor with the named fixture subcommand. */
function intended({ line, cursor }: Caret, name: string): Caret {
  const chars = Array.from(line);
  const before = chars.slice(0, cursor).join("").replace(/\S+$/u, "");
  const prefix = `${before}${name} `;

  return { line: prefix + chars.slice(cursor).join(""), cursor: Array.from(prefix).length };
}

const press = fc.record({
  key: fc.constantFrom("Enter", "Tab", "Escape"),
  mode: fc.constantFrom("down", "repeat", "up"),
});

const action = fc.oneof(
  press,
  fc.record({
    op: fc.constantFrom("click", "frame", "one", "all", "boundary", "reattach", "cycle"),
  }),
  fc.record({
    input: fc.constantFrom(
      "c",
      "k",
      "h",
      "e",
      "cc",
      "kk",
      "🍒",
      del,
      left,
      right,
      ctrlC,
      ctrlU,
      ctrlBackslash
    ),
  })
);

type Action = typeof action extends fc.Arbitrary<infer T> ? T : never;

function terminal() {
  let shell = initial;
  let visible = initial;
  let computed: Caret | null = null;
  let prompt = true;
  let echoes: Caret[] = [];
  // All still-possible positions of the last frame in the shell's actual history, including zero.
  let history: Caret[] = [initial];
  let frames: Array<() => void> = [];
  const heldKeys = new Set<string>();
  const recovery = createPromptRecovery();
  const physicallyHeld = new Set<string>();
  const writes: string[] = [];

  const attach = () =>
    createCompletion({
      terminalId: "model",
      registry,
      heldKeys,
      recovery,
      canStartPrompt: () => true,
      reading: (): PromptReading => ({
        ...visible,
        atPrompt: prompt,
        anchor: prompt ? { row: 0, col: visible.cursor } : null,
      }),
      write: (bytes) => writes.push(bytes),
      setTimer: () => () => {},
      frame: (fn) => frames.push(fn),
    });

  let popup = attach();
  popup.setEnabled(true);
  computed = initial;

  function enqueue(bytes: string) {
    const steps = bytes === left || bytes === right ? [bytes] : Array.from(bytes);

    for (const part of steps) {
      shell = apply(shell, part);
      echoes.push(shell);
      history.push(shell);
    }
  }

  function input(bytes: string) {
    popup.noteInput(bytes);
    enqueue(bytes);
  }

  function frame() {
    popup.changed();

    for (const fn of frames.splice(0)) fn();
    computed = prompt ? visible : null;

    const firstPossible = history.findIndex(
      (s) => s.line === visible.line && s.cursor === visible.cursor
    );

    if (firstPossible >= 0) history = history.slice(firstPossible);
  }

  function echo(count: number) {
    visible = echoes.splice(0, count).at(-1) ?? visible;
    popup.changed();
  }

  function newPrompt(kind: "submit" | "redraw" | "reattach") {
    prompt = false;
    computed = null;

    if (kind === "reattach") {
      popup.suspend();
      popup.dispose();
      frames = [];
      popup = attach();
      popup.suspend();
      popup.setEnabled(true);
    } else if (kind === "submit") {
      popup.noteInput("\r");
      popup.promptBoundary("commandStart", true);
      // This fixture starts another command only after submitting all earlier input.
      shell = initial;
      visible = shell;
      echoes = [];
      history = [shell];
    }

    popup.promptBoundary("promptStart", true);
    prompt = true;
    popup.promptBoundary("inputStart", true);
    popup.changed();
  }

  function checkWrite(name: string | undefined) {
    expect(writes).toHaveLength(1);
    expect(echoes).toHaveLength(0);
    expect(history).toHaveLength(1);
    expect(computed).toEqual(shell);
    expect(visible).toEqual(shell);

    if (name === undefined) throw new Error("wrote without a selected suggestion");
    const expected = intended(shell, name);
    enqueue(writes.shift() ?? "");
    expect(shell).toEqual(expected);
  }

  function click() {
    const { items, selected } = popup.view();
    popup.accept(selected);

    if (writes.length) checkWrite(items[selected]?.name);
  }

  function accept(key: string, mode: string) {
    const { items, selected } = popup.view();
    const name = items[selected]?.name;

    const taken = popup.handleKey({
      key,
      type: mode === "up" ? "keyup" : "keydown",
      repeat: mode === "repeat",
      altKey: false,
      shiftKey: false,
      metaKey: false,
      isComposing: false,
      ctrlKey: false,
      preventDefault: () => {},
    });

    if (mode === "repeat" && physicallyHeld.has(key)) {
      expect(taken).toBe(true);
      expect(writes).toHaveLength(0);

      return;
    }

    physicallyHeld.delete(key);

    if (mode === "up") return;

    if (key !== "Escape") expect(taken).toBe(writes.length > 0);

    if (taken) physicallyHeld.add(key);

    if (writes.length) {
      expect(taken).toBe(true);
      checkWrite(name);
    } else if (!taken) {
      if (key === "Enter") {
        newPrompt("submit");
      } else input(key === "Tab" ? "\t" : "\x1b");
    }
  }

  function step(op: Action) {
    if ("input" in op) return input(op.input);

    if ("key" in op) return accept(op.key, op.mode);

    switch (op.op) {
      case "one":
        return echo(1);
      case "all":
        return echo(echoes.length);
      case "frame":
        return frame();
      case "boundary":
        return newPrompt("redraw");
      case "reattach":
        return newPrompt("reattach");
      case "click":
        return click();
      case "cycle":
        input("h");
        input(del);
        input("h");
        echo(1);
        frame();

        return click();
    }
  }

  return { step, shell: () => shell, dispose: () => popup.dispose() };
}

test("completion edits only the observed shell word and never leaks a swallowed key repeat", () => {
  const seed = Number(process.env.POLARIS_PBT_SEED ?? Date.now() % 2_147_483_647);
  console.info(`Completion property: 2000 runs; POLARIS_PBT_SEED=${seed}`);
  fc.assert(
    fc.property(fc.array(action, { minLength: 12, maxLength: 60 }), (trace) => {
      const t = terminal();
      t.step({ key: "Tab", mode: "down" });
      expect(t.shell().line).not.toBe(initial.line);
      t.step({ op: "reattach" });
      t.step({ key: "Tab", mode: "repeat" });
      t.step({ key: "Enter", mode: "down" });
      t.step({ op: "frame" });

      for (const op of trace) t.step(op);
      t.dispose();
    }),
    { numRuns: 2_000, seed }
  );
}, 30_000);

function generatorTerminal(word = "item") {
  const generatorRegistry = createSpecRegistry({});
  generatorRegistry.register("probe", {
    name: "probe",
    args: {
      name: "item",
      suggestions: [word],
      generators: { script: ["list-items"], splitOn: "\n" },
    },
  });
  let shell: Caret = { line: "", cursor: 0 };
  let visible = shell;
  let starts = 0;
  const timers = new Set<() => void>();

  let replayParsed = true;
  let prompt = true;
  const heldKeys = new Set<string>();
  const recovery = createPromptRecovery();

  function attach() {
    const popup = createCompletion({
      terminalId: "generator-property",
      registry: generatorRegistry,
      heldKeys,
      recovery,
      canStartPrompt: () => replayParsed,
      reading: () => ({
        ...visible,
        anchor: prompt ? { row: 0, col: visible.cursor } : null,
        atPrompt: prompt,
      }),
      frame: (fn) => fn(),
      setTimer: (fn) => {
        timers.add(fn);

        return () => {
          timers.delete(fn);
        };
      },
      write: (bytes) => {
        throw new Error(
          `Completion wrote ${JSON.stringify(bytes)} for ${JSON.stringify(visible)} while the shell held ${JSON.stringify(shell)}`
        );
      },
    });

    popup.configure({
      cwd: () => "/work",
      runGenerator: async () => {
        starts++;

        return { stdout: "item\n", exitCode: 0, truncated: false, cached: false };
      },
    });
    popup.setEnabled(true);

    return popup;
  }

  let popup = attach();

  function submit() {
    send("\r", true);
    popup.promptBoundary("commandStart", true);
    popup.promptBoundary("promptStart", true);
    visible = shell;
    popup.promptBoundary("inputStart", true);
    popup.changed();
  }

  function send(bytes: string, keyboard: boolean) {
    if (!bytes.length) return;

    if (keyboard) popup.noteKeystroke();
    popup.noteInput(bytes);

    const submitted = bytes.lastIndexOf("\r");
    shell =
      submitted < 0
        ? apply(shell, bytes)
        : apply({ line: "", cursor: 0 }, bytes.slice(submitted + 1));
  }

  function input(bytes: string, keyboard: boolean) {
    for (const char of bytes) {
      send(char, keyboard);
      visible = shell;
      popup.changed();
    }
  }

  function background(text: string, frame: boolean) {
    visible = { line: text, cursor: Array.from(text).length };

    if (frame) popup.changed();
  }

  async function runTimers() {
    for (const timer of timers) {
      timers.delete(timer);
      timer();
    }

    // Drain complete()'s async spec lookup and generator pipeline, not just the debounce callback.
    await new Promise<void>((resolve) => setImmediate(resolve));

    return starts;
  }

  function reattach(typeahead: string, trace: ReconnectTrace) {
    const { timing, replayCycles, earlyCycle } = trace;
    const bytes = earlyCycle ? `old\r${typeahead}` : typeahead;
    popup.promptBoundary("commandStart", true);
    prompt = false;

    if (timing === "beforeDrop") send(bytes, true);
    popup.suspend();

    if (timing === "duringDrop") send(bytes, true);
    popup.dispose();
    replayParsed = false;
    popup = attach();
    popup.suspend();

    if (timing === "duringReplay") send(bytes, true);

    for (let i = 0; i < replayCycles; i++) {
      prompt = true;
      popup.promptBoundary("commandStart", true);
      popup.promptBoundary("promptStart", true);
      popup.promptBoundary("inputStart", true);
      popup.changed();
    }

    // Transport is drained. Even a live C for an older submission cannot account for its trailing bytes.
    replayParsed = true;
    prompt = true;

    if (earlyCycle) popup.promptBoundary("commandStart", true);
    popup.promptBoundary("promptStart", true);
    popup.promptBoundary("inputStart", true);
    popup.changed();
  }

  function popupMark(kind: "commandStart" | "promptStart" | "inputStart") {
    popup.promptBoundary(kind, true);
    prompt = kind === "inputStart";
  }

  function tryStale(key: string) {
    if (key === "click") {
      popup.accept(popup.view().selected);

      return;
    }

    expect(
      popup.handleKey({
        key,
        type: "keydown",
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault: () => {},
      })
    ).toBe(false);
  }

  return {
    submit,
    mark: popupMark,
    input,
    send,
    background,
    runTimers,
    reattach,
    tryStale,
    frame: () => popup.changed(),
    dispose: () => popup.dispose(),
  };
}

const outputFrames = fc.array(
  fc.record({
    suffix: fc.string({ unit: fc.constantFrom("c", "k", "h", "🍒"), minLength: 1, maxLength: 8 }),
    beforeFrame: fc.boolean(),
  }),
  { minLength: 1, maxLength: 6 }
);

test("Host generators only start for an echoed user line, never for background output", async () => {
  const seed = Number(process.env.POLARIS_PBT_SEED ?? Date.now() % 2_147_483_647);
  console.info(`Generator property: 2000 runs; POLARIS_PBT_SEED=${seed}`);
  await fc.assert(
    fc.asyncProperty(outputFrames, async (outputs) => {
      const t = generatorTerminal();
      t.submit();
      t.input("probe item", true);
      expect(await t.runTimers()).toBe(1);

      for (const phase of ["output-only", "typed"]) {
        t.submit();

        if (phase === "typed") t.input("probe i", true);

        for (const { suffix, beforeFrame } of outputs) {
          t.background(`probe ${suffix}`, !beforeFrame);
          expect(await t.runTimers()).toBe(1);
          t.frame();
          expect(await t.runTimers()).toBe(1);
        }
      }

      t.submit();
      t.input("probe item", false);
      expect(await t.runTimers()).toBe(1);
      t.dispose();
    }),
    { numRuns: 2_000, seed }
  );
}, 30_000);

const reconnectTrace = fc.record({
  tail: fc.array(fc.constantFrom("c", "k", "h", "e", "🍒"), { minLength: 1, maxLength: 6 }),
  timing: fc.constantFrom("beforeDrop", "duringDrop", "duringReplay"),
  earlyCycle: fc.boolean(),
  replayCycles: fc.integer({ min: 0, max: 3 }),
  newTyping: fc.boolean(),
  key: fc.constantFrom("click", "Tab", "Enter"),
});

type ReconnectTrace = typeof reconnectTrace extends fc.Arbitrary<infer T> ? T : never;

test("replay and a partial live redraw cannot authorize edits or generators over typeahead", async () => {
  const seed = Number(process.env.POLARIS_PBT_SEED ?? Date.now() % 2_147_483_647);
  console.info(`Reattach property: 2000 runs; POLARIS_PBT_SEED=${seed}`);
  await fc.assert(
    fc.asyncProperty(reconnectTrace, async (trace) => {
      const { tail, newTyping, key } = trace;
      const t = generatorTerminal(`i${tail.join("")}x`);

      try {
        t.submit();
        t.reattach(`probe i${tail.join("")}`, trace);

        // Even a matching post-reattach keystroke can appear to be echoed by delayed pre-drop bytes.
        if (newTyping) t.send("probe i", true);
        let shown = "probe i";

        for (const byte of tail) {
          t.background(shown, true);
          expect(await t.runTimers()).toBe(0);
          shown += byte;
        }

        t.tryStale(key);
        t.background(shown, true);
        expect(await t.runTimers()).toBe(0);
        t.tryStale(key);
        t.submit();
        t.input("probe i", true);
        expect(await t.runTimers()).toBe(1);
      } finally {
        t.dispose();
      }
    }),
    { seed, numRuns: 2_000 }
  );
}, 30_000);

const interruptTrace = fc.record({
  interrupt: fc.constantFrom(ctrlC, ctrlU, ctrlBackslash),
  tail: fc.array(fc.constantFrom("c", "k", "e", "🍒"), { minLength: 1, maxLength: 6 }),
  splitAt: fc.nat(15),
  longPaste: fc.boolean(),
  restartCommand: fc.boolean(),
  lateKeystrokes: fc.boolean(),
  repeatBoundary: fc.boolean(),
  key: fc.constantFrom("Tab", "Enter", "click"),
});

test("signed marks after an interrupt cannot discard typeahead the shell has not shown", async () => {
  const seed = Number(process.env.POLARIS_PBT_SEED ?? Date.now() % 2_147_483_647);
  console.info(`Interrupt property: 2000 runs; POLARIS_PBT_SEED=${seed}`);
  await fc.assert(
    fc.asyncProperty(interruptTrace, async (trace) => {
      const chars = Array.from(`probe i${trace.tail.join("")}`);

      // A large undelimited paste also exercises input the controller can no longer predict byte for byte.
      if (trace.longPaste) chars.push("x".repeat(2048));
      const splitAt = Math.min(trace.splitAt, chars.length);
      const t = generatorTerminal(`i${trace.tail.join("")}x`);

      try {
        t.submit();
        t.input("old", true);
        t.send(trace.interrupt, true);
        t.send(chars.slice(0, splitAt).join(""), true);

        if (trace.restartCommand) t.mark("commandStart");
        t.mark("promptStart");
        t.send(chars.slice(splitAt).join(""), true);
        t.mark("inputStart");

        if (trace.repeatBoundary) {
          t.mark("promptStart");
          t.mark("inputStart");
        }

        t.background("", true);

        // A new gesture cannot take credit for identical bytes from the delayed interrupt redraw.
        if (trace.lateKeystrokes) t.send("probe i", true);
        let shown = "probe i";

        for (const char of trace.tail) {
          t.background(shown, true);
          expect(await t.runTimers()).toBe(0);
          shown += char;
        }

        t.tryStale(trace.key);
        t.submit();
        t.input("probe i", true);
        expect(await t.runTimers()).toBe(1);
      } finally {
        t.dispose();
      }
    }),
    { seed, numRuns: 2_000 }
  );
}, 30_000);
