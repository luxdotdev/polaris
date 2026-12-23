/**
 * How the Changes tab and Review name what else changed while a session worked in a checkout it
 * shares (ADR 0153): files left out of its diff, and files in it that others changed too.
 */
import type { ChangedBy, OtherChange, OtherChanges } from "@polaris/protocol";
import type { DiffFile } from "./diff.ts";
import { plural } from "./format.ts";

const nameOf = ({ sessionId, title }: ChangedBy) =>
  title.trim() || (sessionId === null ? "another agent session" : "an untitled agent session");

const namesOf = (by: ReadonlyArray<ChangedBy>) => by.map(nameOf).join(", ");

/** What span of work the diff shows. */
export type During = "turn" | "turns" | "session";

const DURING = { turn: "this turn", turns: "these turns", session: "this session" } as const;

export const countOf = ({ files, more }: OtherChanges) => files.length + more;

/** "3 other files changed during this turn". */
export const otherChangesTitle = (others: OtherChanges, during: During) =>
  `${plural(countOf(others), "other file")} changed during ${DURING[during]}`;

/** Who changed a file left out of the diff. */
export const changedByText = ({ by }: OtherChange) =>
  by.length === 0 ? "Not recorded by a session" : namesOf(by);

export const alsoChangedText = (by: ReadonlyArray<ChangedBy>) => `Also changed by ${namesOf(by)}`;

/** Marks the parsed files others changed too, from the answer's file index. */
export const withAlsoChanged = (
  files: ReadonlyArray<DiffFile>,
  index: ReadonlyArray<{
    readonly path: string;
    readonly alsoChangedBy?: ReadonlyArray<ChangedBy> | undefined;
  }>
): ReadonlyArray<DiffFile> => {
  const shared = new Map(index.map((file) => [file.path, file.alsoChangedBy]));

  return files.map((file) => {
    const alsoChangedBy = shared.get(file.path);

    return alsoChangedBy === undefined ? file : { ...file, alsoChangedBy };
  });
};

/** Several diffs' lists as one, less the files any of them shows. */
export const mergeOtherChanges = (
  all: ReadonlyArray<OtherChanges>,
  shown: ReadonlySet<string>
): OtherChanges | null => {
  const files = new Map<string, OtherChange>();

  for (const change of all.flatMap((others) => others.files)) {
    if (shown.has(change.path)) continue;
    const known = files.get(change.path);
    const by = new Map([...(known?.by ?? []), ...change.by].map((one) => [one.sessionId, one]));

    files.set(change.path, { ...change, by: [...by.values()] });
  }

  const merged = {
    files: [...files.values()].toSorted((a, b) => (a.path < b.path ? -1 : 1)),
    // The same unlisted files may be in each: the largest count is the only sure one.
    more: Math.max(0, ...all.map(({ more }) => more)),
  };

  return countOf(merged) === 0 ? null : merged;
};
