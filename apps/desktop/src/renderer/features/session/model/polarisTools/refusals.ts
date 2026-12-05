/**
 * A refusal in words (DESIGN.md, Polaris tools): what was wrong, short on the row and whole in
 * the well, without the Attempt refs and session ids Polaris's findings carry for the agent.
 */
import { Option, Schema } from "effect";
import { fixInWords } from "./fixes.ts";
import { scrubIds } from "./ids.ts";
import type { Refusal } from "./types.ts";
import { lowerFirst } from "./words.ts";

const Issue = Schema.Struct({
  path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
  message: Schema.optionalKey(Schema.String),
});

const decodeIssues = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Issue)));

// Claude Code's MCP client: "Error: MCP error -32602: Input validation error: … for tool x: [json]".
const ARGUMENTS = /Invalid arguments for tool \S+: (\[[\s\S]*\])\s*$/;

/** The first schema issue of a call the Harness refused before it reached Polaris. */
const issueOf = (text: string): string | null => {
  const json = ARGUMENTS.exec(text)?.[1];
  const issues = json === undefined ? Option.none() : decodeIssues(json);

  if (Option.isNone(issues)) return null;
  const [first] = issues.value;

  if (first === undefined) return null;
  const path = (first.path ?? []).join(".");
  const message = (first.message ?? "").replace(/^Invalid input:? ?/, "");

  if (path === "") return message;

  return message === "" ? path : `${path}: ${message}`;
};

/** A Harness's own failure, which never reached Polaris (or never came back), in words. */
const HARNESS: ReadonlyArray<readonly [RegExp, string]> = [
  [/JSON parse failed/, "The input wasn't valid JSON"],
  [/Schema validation failed/, "The input didn't match the tool's schema"],
  [/This binding has no such tool/, "This session doesn't have that Polaris tool"],
  [/No such tool available/, "No Polaris tool by that name"],
  [/HTTP 401/, "Polaris didn't accept this session's token"],
  [/tool call failed for `polaris\//, "The call didn't reach Polaris"],
  [/approval review did not finish/, "The permission review timed out"],
  [/rejected due to unacceptable risk/, "The permission review rejected it"],
];

export const harnessFailure = (text: string): string | null => {
  const issue = issueOf(text);

  if (issue !== null) return `Invalid input: ${issue}`;

  return HARNESS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
};

/** A finding's message whose whole is ids and branches, as the words that matter. */
const MESSAGES: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string]> = [
  [
    /^Attempt \S+'s Claim changed at revision \d+; it now claims (\S+)$/,
    (m) => `Its Claim changed; it now claims ${m[1]}`,
  ],
  [/^Attempt \S+ is at revision \d+$/, () => "Attempt changed"],
  [/^Task (\S+) is at revision \d+$/, (m) => `${m[1]} changed`],
  [/^Attempt \S+ has no Claim to review$/, () => "No Claim to review"],
  [/^Attempt \S+ is (blocked|already in review)$/, (m) => `Attempt is ${m[1]}`],
  [/^Merging .+ conflicts in (.+); nothing was merged$/, (m) => `Merge conflicts in ${m[1]}`],
  [
    /^(attempt|session) .+ is unknown or ambiguous$/i,
    (m) =>
      m[1] === "attempt"
        ? "No Attempt, or more than one, matches that name"
        : "No session, or more than one, has that name",
  ],
  [/^"(.+)" matches (\d+) sessions/, (m) => `${m[2]} sessions match “${m[1]}”`],
  [/^Task \S+ has active Attempt \S+$/, () => "Already has an active Attempt"],
  [/^Invalid input for [\w.-]+: (.+?)\.?$/, (m) => upperFirst(m[1] ?? "")],
  [/^Invalid input for [\w.-]+\.?$/, () => "The input didn't match the tool's schema"],
  [
    /^The (?:Lead's|lead) checkout(?: at \S+)? has uncommitted changes on \S+: (.+)$/,
    (m) => `The lead's checkout has uncommitted changes in ${m[1]}`,
  ],
  [
    /^The Claim names \S+ at (\S+); \S+ is at (\S+)$/,
    (m) => `The Claim names ${m[1]}, but its branch is at ${m[2]}`,
  ],
  [/^The lead branch \S+ no longer exists$/, () => "The lead branch no longer exists"],
  [/^The lead branch \S+ is checked out at /, () => "The lead branch is checked out elsewhere"],
  [/^The lead checkout at \S+ is not on a branch$/, () => "The lead checkout isn't on a branch"],
  [
    /^The lead checkout at \S+ already has a merge in progress/,
    () => "The lead checkout already has a merge in progress",
  ],
  [
    /^\S+ holds a directory git doesn't know as a worktree$/,
    () => "A directory git doesn't know is where the worktree goes",
  ],
  [/^No session matches /, () => "No session matches"],
  [/^Task \S+ has no active worker$/, () => "No active worker"],
  [/^git .*worktree add /, () => "Couldn't create the worktree"],
  [
    /^session \S+ already carries an active Attempt$/,
    () => "Its session already carries an active Attempt",
  ],
];

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const wordsOf = (message: string) => {
  for (const [pattern, words] of MESSAGES) {
    const m = pattern.exec(message);

    if (m !== null) return words(m);
  }

  return message;
};

/** The refusal the well shows: its message in words, ids short. */
export const explained = (refusal: Refusal): Refusal => ({
  ...refusal,
  message: scrubIds(wordsOf(refusal.message)),
  fix: refusal.fix === null ? null : fixInWords(refusal.fix),
});

/** The row's detail for a refusal, where the finding's own message reads as a log line. */
const DETAIL = new Map([["E-RATE", "too soon after the last one"]]);

export const refusalDetail = (refusal: Refusal) =>
  DETAIL.get(refusal.code) ?? lowerFirst(refusal.message);
