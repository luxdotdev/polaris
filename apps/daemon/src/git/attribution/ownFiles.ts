/**
 * What a Teammate reads of an attributed diff (ADR 0153): only files no other Agent Session
 * changed. Their Share covers one session, so another's path or line may not reach them. Pure.
 */
import { addsAny, covers, editSet, type LineEdit, type PlacedEdit } from "./edits.ts";
import {
  type Claim,
  claimedByOthers,
  claimsOn,
  type Evidence,
  known,
  nameOnly,
  setOf,
  Verdict,
} from "./verdicts.ts";

/** A changed path, and whether its Turns left a file there. */
export type Left = ReadonlyMap<string, { readonly status: "added" | "modified" | "deleted" }>;

/** Each changed path's edits; null, or missing, when they couldn't be read. */
export type Diffs = ReadonlyMap<string, ReadonlyArray<PlacedEdit> | null>;

const isEdit = ({ how }: Claim) => how === "edit";

const claimedPaths = (others: Evidence["others"]) =>
  new Set([...others.values()].flatMap((writer) => [...writer.claims.keys()]));

const isHere = (left: Left, path: string) => {
  const now = left.get(path);

  return now !== undefined && now.status !== "deleted";
};

/** Every claim of others' on a path whose file is gone: anyone may have moved its text elsewhere. */
const goneClaims = ({ mine, others }: Evidence, left: Left): ReadonlyArray<Claim> => {
  const paths = new Set([...claimedPaths(others), ...mine.claims.keys(), ...left.keys()]);

  return [...paths].flatMap((path) => {
    if (isHere(left, path)) return [];
    const both = claimsOn(mine, path).length > 0;

    // One past a cut-short list may be theirs: only where this session was too.
    return [...others.values()].flatMap((writer) =>
      both ? claimsOn(writer, path) : (writer.claims.get(path) ?? [])
    );
  });
};

/** The lines a writer left in a file, by its claims in order; a command may have seen another's removal. */
const linesLeft = (claims: ReadonlyArray<Claim>): ReadonlySet<string> => {
  const left = new Set<string>();

  for (const { how, edits } of claims)
    for (const { removed, added } of edits ?? []) {
      if (how !== "command") for (const line of removed) left.delete(line);

      for (const line of added) left.add(line);
    }

  return left;
};

/** What others left in files still there that the diff no longer holds. */
const goneLines = ({ others }: Evidence, left: Left, diffs: Diffs): ReadonlyArray<LineEdit> =>
  [...others.values()].flatMap((writer) =>
    [...writer.claims].flatMap(([path, claims]) => {
      if (!isHere(left, path)) return [];
      const now = new Set((diffs.get(path) ?? []).flatMap((edit) => edit.added));
      const added = [...linesLeft(claims)].filter((line) => !now.has(line));

      return added.length === 0 ? [] : [{ removed: [], added }];
    })
  );

/** The files still there that another changed in a way known by name alone: its text may have left. */
const namedHere = ({ others }: Evidence, left: Left): ReadonlyArray<string> =>
  [...others.values()].flatMap((writer) =>
    [...writer.claims].flatMap(([path, claims]) =>
      isHere(left, path) && nameOnly(claims) ? [path] : []
    )
  );

/** Both have commands that changed more files than they list: a gone one may be in neither list. */
const bothCutShort = ({ mine, others }: Evidence) =>
  mine.unlistedAfter.length > 0 &&
  [...others.values()].some((writer) => writer.unlistedAfter.length > 0);

/** What its own file tool wrote is this session's; anything else may have been moved there. */
const mayBeMoved = (mine: ReadonlyArray<Claim>) => mine.length === 0 || !mine.every(isEdit);

/** From when another may have written with no record of it (yet); Infinity when all is known. */
const unknownFrom = ({ others }: Evidence): number =>
  Math.min(
    Infinity,
    ...[...others.values()].flatMap(({ unseen, unsettledFrom }) => [
      unsettledFrom,
      ...unseen.map(({ from }) => from),
    ])
  );

/** The text of others' that isn't where they put it, and whether any may be missing. */
const movedText = (evidence: Evidence, left: Left, diffs: Diffs) => {
  const gone = goneClaims(evidence, left);
  const named = namedHere(evidence, left);

  // What this session's commands took out of such a file may be the other's.
  const taken = named.flatMap((path) =>
    claimsOn(evidence.mine, path).filter((claim) => !isEdit(claim))
  );

  const lines = [
    ...known(gone),
    ...goneLines(evidence, left, diffs),
    ...known(taken).map(({ removed }): LineEdit => ({ removed: [], added: removed })),
  ];

  return {
    lines,
    any: gone.length + lines.length + named.length > 0,
    unread: nameOnly(gone) || nameOnly(taken),
  };
};

/** The paths whose lines say whether others' text is still where they put it. */
export const othersPaths = (evidence: Evidence): ReadonlyArray<string> => [
  ...claimedPaths(evidence.others),
];

/**
 * The paths of this session's whose lines `ownFilesOnly` reads, once `diffs` holds `othersPaths`:
 * none while every write of others' is known and where they made it.
 */
export const ownPaths = (evidence: Evidence, left: Left, diffs: Diffs): ReadonlyArray<string> =>
  unknownFrom(evidence) === Infinity && !movedText(evidence, left, diffs).any
    ? []
    : [...left.keys()].filter((path) => claimsOn(evidence.mine, path).length > 0);

/**
 * Whether this session's evidence alone accounts for every edit of a file: what its file tools
 * wrote, and what its commands and lone Turns changed before anyone could write unrecorded.
 */
const accountedFor = (evidence: Evidence, path: string, diffs: Diffs, unknown: number): boolean => {
  const edits = diffs.get(path) ?? [];

  const mine = setOf(
    claimsOn(evidence.mine, path).filter(
      (claim) =>
        isEdit(claim) || unknown === Infinity || (claim.at !== undefined && claim.at.to <= unknown)
    )
  );

  // With no lines (a binary, a mode, an empty file) nothing says who wrote it.
  return edits.length > 0 && edits.every((edit) => covers(mine, edit));
};

/**
 * `found` with every file another session changed too left out, and every file this session's
 * command or Turn may have moved another's text into (`git mv` of a file the other had edited).
 * While another may have written unrecorded, or text of theirs is gone from its file, only files
 * this session's evidence accounts for stay.
 */
export const ownFilesOnly = (
  found: ReadonlyMap<string, Verdict>,
  evidence: Evidence,
  left: Left,
  diffs: Diffs
): ReadonlyMap<string, Verdict> => {
  const unknown = unknownFrom(evidence);
  const moved = movedText(evidence, left, diffs);
  const unread = moved.unread || bothCutShort(evidence);
  const theirs = editSet(moved.lines);
  const others = Verdict.Others({ by: [...evidence.others.keys()] });

  const mayHoldTheirs = (path: string) => {
    const claims = claimsOn(evidence.mine, path);

    if ((!moved.any && !unread) || !mayBeMoved(claims)) return false;

    return (
      unread ||
      claims.length === 0 ||
      nameOnly(claims) ||
      known(claims).some((edit) => addsAny(theirs, edit))
    );
  };

  return new Map(
    [...found].map(([path, verdict]) => [
      path,
      Verdict.$match(verdict, {
        Own: () =>
          claimedByOthers(evidence, path) ||
          ((unknown < Infinity || (moved.any && isHere(left, path))) &&
            !accountedFor(evidence, path, diffs, unknown)) ||
          (isHere(left, path) && mayHoldTheirs(path))
            ? others
            : verdict,
        OwnEdits: ({ by }) => Verdict.Others({ by }),
        Shared: ({ by }) => Verdict.Others({ by }),
        Others: () => verdict,
        Unexplained: () => verdict,
      }),
    ])
  );
};
