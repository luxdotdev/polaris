/** The harness of the authorship tests (ADR 0144, E5). */
import { defaultRegistry, type GeneratorRequest } from "@polaris/command-completion";
import type { PromptReading } from "../prompt/index.ts";
import { createCompletion, GENERATOR_DEBOUNCE_MS } from "./controller.ts";
import { codePointLength } from "./text.ts";

export const NONCE = "0123456789abcdef0123456789abcdef";

interface Timer {
  readonly at: number;
  readonly fn: () => void;
  cancelled: boolean;
}

/** A completion over a reading the test sets, with real specs and recorded Host generators. */
export const harness = () => {
  let reading: PromptReading = {
    atPrompt: true,
    confirmed: false,
    line: "",
    cursor: 0,
    anchor: { col: 0, row: 0 },
  };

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

  /** `confirmed` when the shell's own report shows the line too, as zsh's does. */
  const show = (line: string, cursor = codePointLength(line), confirmed = false) => {
    reading = { atPrompt: true, confirmed, line, cursor, anchor: { col: 2 + cursor, row: 3 } };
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
    reading = {
      atPrompt: true,
      confirmed: false,
      line,
      cursor,
      anchor: { col: 2 + cursor, row: 3 },
    };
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
