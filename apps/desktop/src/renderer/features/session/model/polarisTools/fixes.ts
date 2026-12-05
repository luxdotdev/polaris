/**
 * A refusal's fix as the well shows it: what to do in words, without the tool names, fields,
 * branches and endpoints Polaris gives the agent. Those stay in Show raw.
 */
import { scrubIds } from "./ids.ts";

const FIXES: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string]> = [
  [/^Claim the committed head on \S+?\.?$/, () => "Commit, then claim the branch's current head"],
  [
    /^Commit or stash them, then accept again;/,
    () => "Commit or stash them in the lead's checkout, then accept again",
  ],
  [
    /^Send it back with mergeConflictBase /,
    () => "Send it back to merge the lead branch first, or merge it yourself and accept again",
  ],
  [/^Accept with mergedHead (\S+), the claimed head/, (m) => `Accept the claimed head, ${m[1]}`],
  [/^Call plan with start /, () => "Start a constellation first"],
  [/^Call send_request from within a turn\.?$/, () => "Make this request from inside a Turn"],
  [
    /^Use the vulnerability_update tool to propose a dismissal/,
    () => "Propose dismissing it, or name the record it duplicates",
  ],
  [/^Call vulnerability_update once with /, () => "Name each duplicate in its own update"],
  [/^Propose it with vulnerability_update /, () => "Propose dismissing it; you decide"],
  [/^Set up tracing in Traces \(⌘5\)\./, () => "Set up tracing in Traces (⌘5)"],
];

// Spans of a fix that only make sense to the agent: an E-INPUT fix's schema pointer, a tool aside.
const ASIDES: ReadonlyArray<readonly [RegExp, string]> = [
  [/ The tool's input schema lists every field\.$/, ""],
  [/ \(read_history shows it\)/, ""],
];

/** A tool name, field list or argument object that no rule rewrote: the fix stays in Show raw. */
const RAW = /\b[a-z]+_[a-z_]+\b|\{|mergedHead|mergeConflictBase|https?:\/\//;

export const fixInWords = (fix: string): string | null => {
  for (const [pattern, words] of FIXES) {
    const m = pattern.exec(fix);

    if (m !== null) return scrubIds(words(m));
  }

  const trimmed = ASIDES.reduce((text, [aside, by]) => text.replace(aside, by), fix);

  return RAW.test(trimmed) ? null : scrubIds(trimmed);
};
