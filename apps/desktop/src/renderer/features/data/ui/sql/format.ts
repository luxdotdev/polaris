/**
 * Explicit view state (ADR 0145) for a SQL tab's Format (03-9): one machine per tab, outside the
 * tab's body, so a result lands only on the text it was asked for and a problem stays on its tab.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

export const FORMAT_STATES = ["idle", "formatting", "failed"] as const;

export interface FormatContext {
  /** The run in flight; a result counts only for its own. */
  readonly attempt: number;
  /** The text the run (or the failed one) started from. */
  readonly from: string;
  /** Why the last run failed; shown until the text changes. */
  readonly problem: string;
}

export type FormatResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly message: string };

export type FormatEvent =
  | { readonly type: "format"; readonly attempt: number; readonly text: string }
  | {
      readonly type: "done";
      readonly attempt: number;
      /** The tab's text when the result arrives. */
      readonly current: string;
      readonly result: FormatResult;
    }
  | { readonly type: "edit"; readonly text: string };

const start = ({
  event,
}: {
  readonly event: { readonly attempt: number; readonly text: string };
}) => ({
  target: "formatting" as const,
  context: { attempt: event.attempt, from: event.text, problem: "" },
});

export const formatMachine = createMachine({
  id: "sqlFormat",
  schemas: {
    context: types<FormatContext>(),
    events: {
      format: types<{ readonly attempt: number; readonly text: string }>(),
      done: types<{
        readonly attempt: number;
        readonly current: string;
        readonly result: FormatResult;
      }>(),
      edit: types<{ readonly text: string }>(),
    },
    emitted: {
      apply: types<{ readonly text: string }>(),
    },
  },
  context: { attempt: 0, from: "", problem: "" },
  initial: "idle",
  states: {
    idle: { on: { format: start } },
    formatting: {
      on: {
        done: ({ context, event }, enq) => {
          if (event.attempt !== context.attempt) return undefined;

          // Typed over meanwhile: the result is for text that is gone.
          if (event.current !== context.from) return { target: "idle" as const };

          if (!event.result.ok)
            return {
              target: "failed" as const,
              context: { ...context, problem: event.result.message },
            };
          enq.emit({ type: "apply", text: event.result.text });

          return { target: "idle" as const };
        },
      },
    },
    failed: {
      on: {
        format: start,
        edit: ({ context, event }) =>
          event.text === context.from ? undefined : { target: "idle" as const },
      },
    },
  },
});

export type FormatSnapshot = ReturnType<typeof formatMachine.resolveState>;

export const formats = createMachineStore(formatMachine);

let attempts = 0;

/** formatMachine's one emitted event, as its schemas type it. */
const isApply = (e: {
  readonly type: string;
}): e is { readonly type: "apply"; readonly text: string } => e.type === "apply";

/**
 * Formats `text` for `key` with `run`, then `apply`s the result only if `read` (the tab's text
 * now) is still `text`. Nothing runs while one is in flight for the key.
 */
export const formatTab = async (
  key: string,
  text: string,
  run: (text: string) => Promise<FormatResult>,
  read: () => string,
  apply: (text: string) => void
) => {
  const attempt = ++attempts;

  if (!formats.send(key, { type: "format", attempt, text })) return;

  const result = await run(text).catch((cause: unknown): FormatResult => ({
    ok: false,
    message: String(cause),
  }));

  const { emitted, snapshot } = formats.step(key, {
    type: "done",
    attempt,
    current: read(),
    result,
  });

  // Only a failure has something to keep; an idle tab is the initial snapshot again.
  if (snapshot.value === "idle") formats.forget(key);

  for (const e of emitted) if (isApply(e)) apply(e.text);
};

/** The tab's text changed: a problem shown for the old text goes. */
export const editedTab = (key: string, text: string) => {
  if (formats.send(key, { type: "edit", text })) formats.forget(key);
};

/** Why Format last failed on this tab, until its text changes; null otherwise. */
export const useFormatProblem = (key: string): string | null =>
  useSyncExternalStore(formats.subscribe, () => {
    const snapshot = formats.get(key);

    return snapshot.value === "failed" ? snapshot.context.problem : null;
  });
