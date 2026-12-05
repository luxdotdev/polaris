import type { Attempt } from "@polaris/protocol";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";

/** The line telling a session that new Attempts on itself start once its current Turn ends. */
export const selfDispatchNotes = (
  binding: ConstellationBinding,
  attempts: ReadonlyArray<Attempt>
): ReadonlyArray<string> => {
  if (binding.kind !== "session") return [];
  const own = attempts.flatMap((a) => (a.sessionId === binding.sessionId ? [a.taskId] : []));

  if (own.length === 0) return [];

  return [
    `${own.join(", ")} ${own.length === 1 ? "runs" : "run"} in your own session and ${own.length === 1 ? "starts" : "start"} when this Turn ends, with ${own.length === 1 ? "its" : "their"} brief as your next prompt. End your Turn now; don't dispatch ${own.length === 1 ? "it" : "them"} again.`,
  ];
};
