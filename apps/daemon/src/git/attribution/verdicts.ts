/**
 * Whose change is it (ADR 0153): each path that changed during an Agent Session's Turns, weighed
 * against what the session and the others in its checkout are known to have written. Pure.
 */
import type { SessionId } from "@polaris/protocol";
import { Data } from "effect";
import { covers, type EditSet, editSet, type LineEdit, type PlacedEdit, proves } from "./edits.ts";
import type { Window } from "./neighbours.ts";

/**
 * One reason to believe a writer changed a path. `edit`: its file tool named it. `command`: the
 * tree changed there while its command ran, whoever wrote it. `turn`: its Turn ran with no other
 * in the checkout. `edits` is null when only the name is known.
 */
export interface Claim {
  readonly how: "edit" | "command" | "turn";
  readonly edits: ReadonlyArray<LineEdit> | null;
  /** When the command or Turn ran; left out when any time could be meant. */
  readonly at?: Window;
}

export interface Writer {
  readonly claims: ReadonlyMap<string, ReadonlyArray<Claim>>;
  /** For each command that changed more files than it lists, the last one listed (in git's order). */
  readonly unlistedAfter: ReadonlyArray<string>;
  /** When it may have written with no record of where: a shell command nothing snapshotted. */
  readonly unseen: ReadonlyArray<Window>;
  /** From when a write may not be recorded yet, its Turn still running; Infinity once all is. */
  readonly unsettledFrom: number;
}

export interface Evidence {
  readonly mine: Writer;
  readonly others: ReadonlyMap<SessionId, Writer>;
}

export type Verdict = Data.TaggedEnum<{
  /** Only this session's: shown whole. */
  Own: Record<never, never>;
  /** Both changed it, and `edits` are proven this session's: only they are shown. */
  OwnEdits: {
    readonly edits: ReadonlyArray<PlacedEdit>;
    readonly by: ReadonlyArray<SessionId>;
  };
  /** Both changed it and they can't be told apart: shown whole, naming `by`. */
  Shared: { readonly by: ReadonlyArray<SessionId> };
  /** Only others': listed, not shown. */
  Others: { readonly by: ReadonlyArray<SessionId> };
  /** Nobody's evidence names it: listed, not shown. */
  Unexplained: Record<never, never>;
}>;

export const Verdict = Data.taggedEnum<Verdict>();

const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** A path past a cut-short list may be one of the files the command left out. */
export const claimsOn = (writer: Writer, path: string): ReadonlyArray<Claim> =>
  writer.claims.get(path) ??
  (writer.unlistedAfter.some((last) => byteOrder(path, last) > 0)
    ? [{ how: "command", edits: null }]
    : []);

export const known = (claims: ReadonlyArray<Claim>) => claims.flatMap((claim) => claim.edits ?? []);

export const isCommand = (claim: Claim) => claim.how === "command";

export const setOf = (claims: ReadonlyArray<Claim>): EditSet =>
  editSet(known(claims.filter((claim) => !isCommand(claim))), known(claims.filter(isCommand)));

export const nameOnly = (claims: ReadonlyArray<Claim>) =>
  claims.some((claim) => claim.edits === null);

/**
 * `command` less what file-tool `edits` account for, null when nothing is left. `unsure` answers
 * when either side is only a name.
 */
const lessEdits = (
  command: Claim,
  edits: ReadonlyArray<Claim>,
  unsure: Claim | null
): Claim | null => {
  if (!isCommand(command) || edits.length === 0) return command;

  if (command.edits === null || nameOnly(edits)) return unsure;
  const set = setOf(edits);
  const left = command.edits.filter((edit) => !covers(set, edit));

  return left.length === 0 ? null : { ...command, edits: left };
};

interface Weighed {
  readonly mine: ReadonlyArray<Claim>;
  readonly theirs: ReadonlyMap<SessionId, ReadonlyArray<Claim>>;
  /** Everyone else with a claim, outweighed or not. */
  readonly named: ReadonlyArray<SessionId>;
}

const isEdit = (claim: Claim) => claim.how === "edit";

/** A command's window can hold someone else's write, so another's file-tool edit outweighs it. */
const weigh = (evidence: Evidence, path: string): Weighed => {
  const mine = claimsOn(evidence.mine, path);

  const others = [...evidence.others].flatMap(([id, writer]) => {
    const claims = claimsOn(writer, path);

    return claims.length === 0 ? [] : [{ id, claims }];
  });

  const theirEdits = others.flatMap(({ claims }) => claims.filter(isEdit));
  const myEdits = mine.filter(isEdit);

  const theirs = others.flatMap(({ id, claims }) => {
    // Kept when unsure: a mark too many beats one missing.
    const left = claims.flatMap((claim) => lessEdits(claim, myEdits, claim) ?? []);

    return left.length === 0 ? [] : [[id, left] as const];
  });

  return {
    mine: mine.flatMap((claim) => lessEdits(claim, theirEdits, null) ?? []),
    theirs: new Map(theirs),
    named: others.map(({ id }) => id),
  };
};

/** Whether another's claim on `path` stands, once this session's file tools account for theirs. */
export const claimedByOthers = (evidence: Evidence, path: string): boolean =>
  weigh(evidence, path).theirs.size > 0;

const contested = ({ mine, theirs }: Weighed) => mine.length > 0 && theirs.size > 0;

/** The paths whose own diff decides them: both this session and another have a claim. */
export const contestedPaths = (
  changed: Iterable<string>,
  evidence: Evidence
): ReadonlyArray<string> => [...changed].filter((path) => contested(weigh(evidence, path)));

/** Each edit of the diff is mine, theirs, or anyone's; one that is anyone's keeps the file whole. */
const divide = (edits: ReadonlyArray<PlacedEdit>, weighed: Weighed): Verdict => {
  const by = [...weighed.theirs.keys()];
  const mine = setOf(weighed.mine);
  const theirs = setOf([...weighed.theirs.values()].flat());
  // An edit of mine known by name alone could be any of the diff's.
  const sure = !nameOnly(weighed.mine);
  const own: Array<PlacedEdit> = [];

  for (const edit of edits) {
    if (proves(mine, theirs, edit)) own.push(edit);
    else if (!sure || !proves(theirs, mine, edit)) return Verdict.Shared({ by });
  }

  if (own.length === edits.length) return Verdict.Own();

  return own.length === 0 ? Verdict.Others({ by }) : Verdict.OwnEdits({ edits: own, by });
};

/** Whether two windows overlap. */
export const meet = (a: Window, b: Window) => a.from < b.to && a.to > b.from;

/** When a writer may have written with no record of where, or none yet: its command still runs. */
const unknownIn = ({ unseen, unsettledFrom }: Writer): ReadonlyArray<Window> =>
  unsettledFrom === Infinity ? unseen : [...unseen, { from: unsettledFrom, to: Infinity }];

/**
 * Who may have written, unrecorded, what only this session's commands saw change (V-516). A file
 * tool or a lone Turn of its own says it did write there.
 */
const unseenDuring = (
  { others }: Evidence,
  mine: ReadonlyArray<Claim>
): ReadonlyArray<SessionId> =>
  mine.every(isCommand)
    ? [...others].flatMap(([id, writer]) =>
        unknownIn(writer).some((span) => mine.some(({ at }) => at === undefined || meet(span, at)))
          ? [id]
          : []
      )
    : [];

const verdictOf = (
  evidence: Evidence,
  path: string,
  diff: ReadonlyArray<PlacedEdit> | null
): Verdict => {
  const weighed = weigh(evidence, path);

  if (weighed.mine.length === 0)
    return weighed.named.length === 0
      ? Verdict.Unexplained()
      : Verdict.Others({ by: weighed.named });

  const unseen = unseenDuring(evidence, weighed.mine);
  const by = [...new Set([...weighed.theirs.keys(), ...unseen])];
  const shared = Verdict.Shared({ by });

  if (weighed.theirs.size === 0) return by.length === 0 ? Verdict.Own() : shared;

  // No lines to compare: a binary, a mode, or a diff too large to read.
  if (diff === null || diff.length === 0) return shared;
  const divided = divide(diff, weighed);

  // What a command saw proves nothing while another, named here or not, may have written unrecorded.
  return unseen.length > 0 && !Verdict.$is("Others")(divided) ? shared : divided;
};

/** Every changed path's verdict; `diffs` holds the contested ones' edits (null: unreadable). */
export const verdicts = (
  changed: Iterable<string>,
  evidence: Evidence,
  diffs: ReadonlyMap<string, ReadonlyArray<PlacedEdit> | null>
): ReadonlyMap<string, Verdict> =>
  new Map([...changed].map((path) => [path, verdictOf(evidence, path, diffs.get(path) ?? null)]));

const isUnexplained = Verdict.$is("Unexplained");

/** The other half of a rename: whoever moved the file, though the evidence names one side. */
const following = (other: Verdict): Verdict =>
  Verdict.$match(other, {
    Own: () => other,
    OwnEdits: () => Verdict.Own(),
    Shared: () => other,
    Others: () => other,
    Unexplained: () => other,
  });

/** Gives a rename's unexplained half its other half's verdict. */
export const followRenames = (
  found: ReadonlyMap<string, Verdict>,
  renames: ReadonlyArray<readonly [from: string, to: string]>
): ReadonlyMap<string, Verdict> => {
  const next = new Map(found);

  for (const [from, to] of renames) {
    const [old, now] = [found.get(from), found.get(to)];

    if (old === undefined || now === undefined) continue;

    if (isUnexplained(old)) next.set(from, following(now));
    else if (isUnexplained(now)) next.set(to, following(old));
  }

  return next;
};

/** Whether any path still needs its rename looked up. */
export const anyUnexplained = (found: ReadonlyMap<string, Verdict>) =>
  [...found.values()].some(isUnexplained);
