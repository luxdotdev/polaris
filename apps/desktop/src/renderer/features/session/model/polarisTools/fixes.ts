/**
 * A refusal's fix as the well shows it: what to do in words, without the tool names, fields,
 * branches and endpoints Polaris gives the agent. A fix no rule knows stays in Show raw.
 */
import { scrubIds } from "./ids.ts";
import { KNOWN_FIXES } from "./knownFixes.ts";

/** " (⌘5)" in a Daemon fix: renderer copy shows shortcuts through chord.ts, never typed. */
const SHORTCUT = /\s\((?:\u2318|\u2325|\u21e7|\u2303)[^)]*\)/gu;

type Rewrite = readonly [RegExp, (m: RegExpExecArray) => string];

/** The Daemon's fixes that name a branch, head, tool or field, rewritten in words. */
const FIXES: ReadonlyArray<Rewrite> = [
  [
    /^Claim branch \S+ with head \S+ \(or an unambiguous prefix of it\) once it holds your work\.$/,
    () => "Commit your work, then claim the branch's current head",
  ],
  [
    /^Recreate \S+ at the integrated work, then accept again\.$/,
    () => "Recreate the lead branch at the integrated work, then accept again",
  ],
  [
    /^Switch that checkout off \S+, then accept again;/,
    () => "Switch that checkout to another branch, then accept again",
  ],
  [
    /^Check out the Lead's branch, then accept again;/,
    () => "Check out the lead branch, then accept again",
  ],
  [/^Move it aside, then accept again;/, () => "Move it aside, then accept again"],
  [
    /^Commit or stash them, then accept again;/,
    () => "Commit or stash them in the lead's checkout, then accept again",
  ],
  [
    /^Send it back with mergeConflictBase /,
    () => "Send it back to merge the lead branch first, or merge it yourself and accept again",
  ],
  [
    /^Merge \S+ into \S+ yourself, then accept with mergedHead /,
    () => "Merge it yourself, then accept again",
  ],
  [/^Accept with mergedHead ([0-9a-f]{7,40})\b/, (m) => `Accept the claimed head, ${m[1]}`],
  [
    /^Review the Claim at \S+, then retry with revision \d+\.$/,
    () => "Review the current Claim, then retry",
  ],
  [
    /^Open \S+, fix setup and dispatch again\.$/,
    () => "Open its session, fix setup and dispatch again",
  ],
  [
    /^Fold this into your next update, or notify again in (\d+)s\.$/,
    (m) => `Fold this into your next update, or notify again in ${m[1]}s`,
  ],
  [/^Call plan with start /, () => "Start a constellation first"],
  [/^Call send_request from within a turn\.?$/, () => "Make this request from inside a Turn"],
  [
    /^Use (?:the vulnerability_update tool|vulnerability_record \{ id, … \}) to propose a dismissal/,
    () => "Propose dismissing it, or name the record it duplicates",
  ],
  [
    /^Call vulnerability_(?:update|record) once with /,
    () => "Name each duplicate in its own update",
  ],
  [
    /^Propose it with vulnerability_(?:update|record) /,
    () => "Propose dismissing it; you or the lead decides",
  ],
  [/^Set up tracing in Traces \(\S+\)\./, () => "Set up tracing in Traces"],
];

// An E-INPUT fix (`mcp/inputIssues.ts`): its issues' own fixes, then the schema pointer.
const ISSUE = String.raw`(?:Send \S+ as [^.;]+|Add \S+: [^.;]+|Set \S+ to [^.;]+|Remove \S+(?:; the fields here are [^.]+)?)\.`;

const INPUT = new RegExp(`^((?:${ISSUE} ?)+) The tool's input schema lists every field\\.$`);

export const fixInWords = (fix: string): string | null => {
  for (const [pattern, words] of FIXES) {
    const m = pattern.exec(fix);

    if (m !== null) return scrubIds(words(m));
  }

  if (KNOWN_FIXES.has(fix)) return fix.replace(SHORTCUT, "");

  return INPUT.exec(fix)?.[1]?.trim() ?? null;
};
