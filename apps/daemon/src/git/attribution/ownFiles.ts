/**
 * What a Teammate reads of an attributed diff (ADR 0153): only files no other Agent Session
 * changed. Their Share covers one session, so another's path or line may not reach them. Pure.
 */
import { addsAny, covers, editSet, type PlacedEdit } from "./edits.ts";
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

/** Files both had a hand in that are gone: this session may have moved their text elsewhere. */
const goneClaims = ({ mine, others }: Evidence, left: Left) => {
  const paths = new Set([...mine.claims.keys(), ...left.keys()]);

  for (const writer of others.values()) for (const path of writer.claims.keys()) paths.add(path);

  return [...paths].flatMap((path) => {
    const now = left.get(path);
    const here = now !== undefined && now.status !== "deleted";

    if (here || claimsOn(mine, path).length === 0) return [];
    const claims = [...others.values()].flatMap((writer) => claimsOn(writer, path));

    return claims.length === 0 ? [] : [{ path, claims }];
  });
};

/** Both have commands that changed more files than they list: a gone one may be in neither list. */
const bothCutShort = ({ mine, others }: Evidence) =>
  mine.unlistedAfter.length > 0 &&
  [...others.values()].some((writer) => writer.unlistedAfter.length > 0);

const isEdit = ({ how }: Claim) => how === "edit";

/** What its own file tool wrote is this session's; anything else may have been moved there. */
const mayBeMoved = (mine: ReadonlyArray<Claim>) => mine.length === 0 || !mine.every(isEdit);

/** The paths whose lines `ownFilesOnly` compares: none while nothing both touched is gone. */
export const comparedPaths = (evidence: Evidence, left: Left): ReadonlyArray<string> => {
  const gone = goneClaims(evidence, left);

  return gone.length === 0
    ? []
    : [
        ...gone.map(({ path }) => path),
        ...[...left.keys()].filter((path) => mayBeMoved(claimsOn(evidence.mine, path))),
      ];
};

/** From when another may have written with no record of it (yet); Infinity when all is known. */
const unknownFrom = ({ others }: Evidence): number =>
  Math.min(
    Infinity,
    ...[...others.values()].flatMap(({ unseen, unsettledFrom }) => [
      unsettledFrom,
      ...unseen.map(({ from }) => from),
    ])
  );

/** The paths whose diff `ownFilesOnly` checks line by line: none while every write is known. */
export const checkedPaths = (evidence: Evidence, left: Left): ReadonlyArray<string> =>
  unknownFrom(evidence) === Infinity
    ? []
    : [...left.keys()].filter((path) => claimsOn(evidence.mine, path).length > 0);

/** Each changed path's edits; null, or missing, when they couldn't be read. */
export type Diffs = ReadonlyMap<string, ReadonlyArray<PlacedEdit> | null>;

/**
 * Whether this session's evidence alone accounts for every edit of a file: what its file tools
 * wrote, and what its commands and lone Turns changed before anyone could write unrecorded.
 */
const accountedFor = (evidence: Evidence, path: string, diffs: Diffs, unknown: number): boolean => {
  const edits = diffs.get(path) ?? [];

  const mine = setOf(
    claimsOn(evidence.mine, path).filter(
      (claim) => isEdit(claim) || (claim.at !== undefined && claim.at.to <= unknown)
    )
  );

  // With no lines (a binary, a mode, an empty file) nothing says who wrote it.
  return edits.length > 0 && edits.every((edit) => covers(mine, edit));
};

/**
 * `found` with every file another session changed too left out, and every file this session's
 * command or Turn may have moved another's text into (`git mv` of a file the other had edited).
 * While another may have written unrecorded, only files this session's evidence accounts for stay.
 */
export const ownFilesOnly = (
  found: ReadonlyMap<string, Verdict>,
  evidence: Evidence,
  left: Left,
  diffs: Diffs
): ReadonlyMap<string, Verdict> => {
  const unknown = unknownFrom(evidence);
  const gone = goneClaims(evidence, left).flatMap(({ claims }) => claims);
  const unread = nameOnly(gone) || bothCutShort(evidence);
  const theirs = editSet(known(gone));
  const others = Verdict.Others({ by: [...evidence.others.keys()] });

  const mayHoldTheirs = (path: string) => {
    const claims = claimsOn(evidence.mine, path);

    if ((gone.length === 0 && !unread) || !mayBeMoved(claims)) return false;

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
          (unknown < Infinity && !accountedFor(evidence, path, diffs, unknown)) ||
          (left.get(path)?.status !== "deleted" && mayHoldTheirs(path))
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
