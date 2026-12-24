import { expect, test } from "bun:test";
import { createSpecRegistry } from "@polaris/command-completion";
import fc from "fast-check";
import { createCompletion } from "./controller.ts";

interface Caret {
  line: string;
  cursor: number;
}

/** A line editor that only inserts at the cursor; Enter submits. */
const apply = ({ line, cursor }: Caret, bytes: string): Caret => {
  if (bytes === "\r") return { line: "", cursor: 0 };
  const chars = Array.from(line);

  const inserted = Array.from(bytes);

  chars.splice(cursor, 0, ...inserted);

  return { line: chars.join(""), cursor: cursor + inserted.length };
};

/** A Terminal whose `probe` spec has a Host generator; counts the generator's starts. */
function generatorTerminal() {
  const registry = createSpecRegistry({});

  registry.register("probe", {
    name: "probe",
    args: {
      name: "item",
      suggestions: ["item"],
      generators: { script: ["list-items"], splitOn: "\n" },
    },
  });
  let shell: Caret = { line: "", cursor: 0 };
  let visible = shell;
  let starts = 0;
  const timers = new Set<() => void>();

  const popup = createCompletion({
    terminalId: "generator-property",
    registry,
    reading: () => ({
      ...visible,
      anchor: { row: 0, col: visible.cursor },
      atPrompt: true,
      confirmed: false,
    }),
    frame: (fn) => fn(),
    setTimer: (fn) => {
      timers.add(fn);

      return () => {
        timers.delete(fn);
      };
    },
    write: (bytes) => {
      throw new Error(`Completion wrote ${JSON.stringify(bytes)} without an accept`);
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

  function send(bytes: string, keyboard: boolean) {
    if (keyboard) popup.noteKeystroke();
    popup.noteInput(bytes);
    shell = apply(shell, bytes);
  }

  return {
    submit() {
      send("\r", true);
      popup.promptBoundary("commandStart", true);
      popup.promptBoundary("promptStart", true);
      visible = shell;
      popup.promptBoundary("inputStart", true);
      popup.changed();
    },
    input(bytes: string, keyboard: boolean) {
      for (const char of bytes) {
        send(char, keyboard);
        visible = shell;
        popup.changed();
      }
    },
    background(text: string, frame: boolean) {
      visible = { line: text, cursor: Array.from(text).length };

      if (frame) popup.changed();
    },
    frame: () => popup.changed(),
    async runTimers() {
      for (const timer of timers) {
        timers.delete(timer);
        timer();
      }

      // Drain complete()'s async spec lookup and generator pipeline, not just the debounce callback.
      await new Promise<void>((resolve) => setImmediate(resolve));

      return starts;
    },
    dispose: () => popup.dispose(),
  };
}

const SEED = Number(process.env.POLARIS_PBT_SEED ?? 1740);

const outputFrames = fc.array(
  fc.record({
    suffix: fc.string({ unit: fc.constantFrom("c", "k", "h", "🍒"), minLength: 1, maxLength: 8 }),
    beforeFrame: fc.boolean(),
  }),
  { minLength: 1, maxLength: 6 }
);

test("Host generators only start for a user-typed line, never for background output", async () => {
  console.info(`Generator property: 2000 runs; POLARIS_PBT_SEED=${SEED}`);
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
    { numRuns: 2_000, seed: SEED }
  );
}, 60_000);

test("async-framed bursts and no-op keys never leave surplus credit for background output (V-174)", async () => {
  const registry = createSpecRegistry({});

  registry.register("probe", {
    name: "probe",
    args: {
      name: "item",
      suggestions: ["item"],
      generators: { script: ["list-items"], splitOn: "\n" },
    },
  });

  const actions = fc.array(
    fc.oneof(
      fc.constant({ kind: "noop" as const, bytes: "\x7f" }),
      fc.constant({ kind: "noop" as const, bytes: "\x1b[C" }),
      fc.record({
        kind: fc.constant("burst" as const),
        text: fc.string({ unit: fc.constantFrom("a", "b", " ", "🍒"), minLength: 1, maxLength: 5 }),
      })
    ),
    { minLength: 1, maxLength: 6 }
  );

  await fc.assert(
    fc.asyncProperty(actions, async (steps) => {
      let visible: Caret = { line: "", cursor: 0 };
      let shell: Caret = { line: "", cursor: 0 };
      let starts = 0;
      const frames: Array<() => void> = [];
      const timers = new Set<() => void>();

      const popup = createCompletion({
        terminalId: "generator-async-property",
        registry,
        reading: () => ({
          ...visible,
          anchor: { row: 0, col: visible.cursor },
          atPrompt: true,
          confirmed: false,
        }),
        frame: (fn) => frames.push(fn),
        setTimer: (fn) => {
          timers.add(fn);

          return () => {
            timers.delete(fn);
          };
        },
        write: () => {
          throw new Error("unexpected write");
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
      popup.promptBoundary("commandStart", true);
      popup.promptBoundary("promptStart", true);
      popup.promptBoundary("inputStart", true);
      popup.changed();

      for (const fn of frames.splice(0)) fn();

      for (const step of steps) {
        if (step.kind === "noop") {
          popup.noteKeystroke();
          popup.noteInput(step.bytes);
        } else {
          for (const ch of step.text) {
            popup.noteKeystroke();
            popup.noteInput(ch);
            shell = apply(shell, ch);
          }

          visible = shell;
          popup.changed();

          for (const fn of frames.splice(0)) fn();
        }
      }

      visible = { line: "probe item", cursor: 10 };
      popup.changed();

      for (const fn of frames.splice(0)) fn();

      for (const timer of timers) {
        timers.delete(timer);
        timer();
      }

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(starts).toBe(0);
      popup.dispose();
    }),
    { numRuns: 300, seed: SEED }
  );
}, 60_000);
