/**
 * A running item as Clients may see it (ADR 0089): each snapshot carries the item's whole text so
 * far, which may end inside a live secret, so that tail waits for the next snapshot or the item's end.
 */
import { type ItemFileChange, TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { liveRedaction, shownSoFar } from "./liveRedaction.ts";
import { type Json, mapStrings, startedTail, type TextRedaction } from "./redaction.ts";

/** Text a person or tool wrote, rather than one word such as a status or a block's type. */
const PROSE = /[\s\p{Cc}]/u;

/** A string that is most likely whole: it loses its end only where that visibly starts a secret. */
const wholeButStart = (live: TextRedaction) => (text: string) =>
  text.slice(0, text.length - startedTail(text, live));

const heldOutput = (output: Json, live: TextRedaction): Json =>
  mapStrings(output, (text) => (PROSE.test(text) ? shownSoFar(text) : wholeButStart(live)(text)));

/** `item`, already redacted, without a tail of its text that may begin a live secret. */
export const heldItem = (item: TurnItem): TurnItem => {
  const live = liveRedaction();

  if (live === null) return item;

  const start = wholeButStart(live);
  const orNull = (text: string | null) => (text === null ? null : start(text));

  const changed = (change: ItemFileChange): ItemFileChange => ({
    ...change,
    path: start(change.path),
    ...(change.patch === undefined
      ? undefined
      : { patch: { ...change.patch, diff: start(change.patch.diff) } }),
  });

  return TurnItem.match(item, {
    AssistantMessage: (said): TurnItem => ({ ...said, text: shownSoFar(said.text) }),
    Reasoning: (thought): TurnItem => ({ ...thought, text: shownSoFar(thought.text) }),
    // Sent whole by the user, never growing.
    UserMessage: (sent): TurnItem => sent,
    CommandExecution: (run): TurnItem => ({
      ...run,
      command: start(run.command),
      ...(run.sentCommand === undefined ? undefined : { sentCommand: start(run.sentCommand) }),
      output: shownSoFar(run.output),
      ...(run.changes === undefined ? undefined : { changes: run.changes.map(changed) }),
    }),
    FileChange: (edit): TurnItem => ({ ...edit, changes: edit.changes.map(changed) }),
    ToolCall: (call): TurnItem => {
      // SAFETY: a TurnItem is plain JSON data, so its open fields hold Json.
      const { input, output } = call as { readonly input: Json; readonly output: Json };

      return {
        ...call,
        ...(Predicate.isString(call.title) ? { title: start(call.title) } : undefined),
        input: mapStrings(input, start),
        output: Predicate.isString(output) ? shownSoFar(output) : heldOutput(output, live),
      };
    },
    Plan: (plan): TurnItem => ({
      ...plan,
      steps: plan.steps.map((step) => ({
        ...step,
        text: start(step.text),
        detail: orNull(step.detail),
      })),
      explanation: orNull(plan.explanation),
    }),
    Error: (error): TurnItem => ({ ...error, message: start(error.message) }),
  });
};
