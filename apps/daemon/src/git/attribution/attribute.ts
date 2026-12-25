/**
 * An Agent Session's part of what changed during its Turns, once others worked in its checkout
 * meanwhile (ADR 0153): gathers the evidence, has `verdicts.ts` weigh it, and writes two trees
 * whose diff is what the session's Turns show, commit and are reviewed on.
 */
import type { ChangedBy, OtherChange, SessionId, Turn, TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import { findRepoRoot } from "../git.ts";
import { interruptibleGit } from "../interrupt.ts";
import type { LineEdit } from "./edits.ts";
import {
  awayFrom,
  mayWrite,
  type PathOf,
  pathsUnder,
  type Worklog,
  WriterBuilder,
} from "./evidence.ts";
import {
  existingFolder,
  overlaps,
  ownerOf,
  rootNames,
  type SessionTurns,
  type Window,
  windowOf,
} from "./neighbours.ts";
import { othersPaths, ownFilesOnly, ownPaths } from "./ownFiles.ts";
import { earlierTurns, startedSince, turnsOf } from "./reaching.ts";
import {
  type ChangedEntry,
  changedEntries,
  editsBetween,
  pathsChanged,
  renamesBetween,
  type TreePair,
  treesOf,
  treeWith,
  undoneEntry,
} from "./trees.ts";
import {
  anyUnexplained,
  contestedPaths,
  type Evidence,
  followRenames,
  Verdict,
  verdicts,
  type Writer,
} from "./verdicts.ts";

type Store = EventStore["Service"];

export interface Attribution {
  readonly root: string;
  /** Trees holding only the session's part: their diff is what its Turns show. */
  readonly base: string;
  readonly head: string;
  /** Files shown whole though others changed them too. */
  readonly shared: ReadonlyMap<string, ReadonlyArray<ChangedBy>>;
  /** Files others changed too, of which only the session's own edits are shown. */
  readonly partly: ReadonlySet<string>;
  /** What changed meanwhile and isn't shown, by path. */
  readonly others: ReadonlyArray<OtherChange>;
}

export interface AttributionRequest {
  readonly store: Store;
  readonly sessions: ReadonlyMap<SessionId, SessionTurns>;
  readonly viewer: SessionTurns;
  /** `neighbours`' answer: other sessions, and the viewer's own Polaris Subagents. */
  readonly nearby: ReadonlyArray<SessionTurns>;
  readonly window: Window;
  readonly root: string;
  /** What the Turns' checkpoints (or the working tree) hold. */
  readonly before: string;
  readonly after: string;
  readonly upTo: number;
  /** Read through a Share: a file another session also changed is left out, not marked. */
  readonly teammate: boolean;
}

/** A Turn that overlapped the window, and whose work it is. */
interface Worked {
  readonly record: SessionTurns;
  readonly owner: SessionId;
  readonly turn: Turn;
}

const git = <A>(run: () => Promise<A>) => interruptibleGit({ try: run, catch: (cause) => cause });

const workedIn = Effect.fnUntraced(function* (request: AttributionRequest) {
  const { sessions, viewer, window } = request;

  return (yield* Effect.forEach([viewer, ...request.nearby], (record) =>
    Effect.map(turnsOf(request.store, record, window), (turns) => {
      const owner = ownerOf(sessions, record, viewer.session.id);

      return turns
        .filter((turn) => overlaps(turn, window))
        .map((turn): Worked => ({ record, owner, turn }));
    })
  )).flat();
});

/** A Turn no other session's overlapped: whatever changed between its checkpoints is its own. */
const ranAlone = (worked: Worked, all: ReadonlyArray<Worked>, window: Window): boolean => {
  const own = windowOf(worked.turn, worked.turn);

  return (
    own.from >= window.from &&
    own.to <= window.to &&
    !all.some(({ owner, turn }) => owner !== worked.owner && overlaps(turn, own))
  );
};

/** What these Turns did, by Turn: their own items, then each of their Harness Subagents'. */
const itemsOf = Effect.fnUntraced(function* (
  { store, upTo }: AttributionRequest,
  turns: ReadonlyArray<Turn>
) {
  const turnIds = turns.map((turn) => turn.id);
  const items = yield* store.readTurnItems({ turnIds, upTo });
  const subagents = yield* store.readSubagents({ turnIds, upTo });

  return new Map(
    turns.map((turn): readonly [TurnId, ReadonlyArray<Worklog>] => [
      turn.id,
      [
        { items: items.get(turn.id) ?? [], during: windowOf(turn, turn) },
        ...(subagents.get(turn.id) ?? []).map((detail) => ({
          items: detail.items,
          during: windowOf(detail.subagent, detail.subagent),
        })),
      ],
    ])
  );
});

type Items = Effect.Success<ReturnType<typeof itemsOf>>;

/**
 * Leaves out others' ended Turns that only read and talked: they can't be whose change it is. One
 * `away` stays, since its commands' snapshots are of another repository.
 */
const thatWrote = (
  worked: ReadonlyArray<Worked>,
  items: Items,
  viewer: SessionId,
  window: Window,
  away: ReadonlySet<SessionId>
) =>
  worked.filter(
    ({ owner, record, turn }) =>
      owner === viewer ||
      away.has(record.session.id) ||
      turn.endedAt === null ||
      (items.get(turn.id)?.some(
        // A Subagent that outlived the Turn may be writing with nothing recorded yet.
        ({ during, items: did }) =>
          during.to === Infinity || did.some((item) => mayWrite(item, window))
      ) ??
        true)
  );

/** The sessions whose Turns' checkpoints are of another repository: only their items count here. */
const elsewhere = async (root: string, records: Iterable<SessionTurns>) => {
  const found = new Set<SessionId>();

  for (const { session } of new Set(records))
    if ((await findRepoRoot(existingFolder(session.cwd))) !== root) found.add(session.id);

  return found;
};

/** The trees around each Turn; one whose checkpoint is gone is left out. */
const pairsOf = async (root: string, turns: ReadonlyArray<Turn>) => {
  const known = turns.flatMap((turn) =>
    turn.checkpointBefore === null || turn.checkpointAfter === null
      ? []
      : [{ id: turn.id, ends: [turn.checkpointBefore, turn.checkpointAfter] }]
  );

  const trees = await treesOf(
    root,
    known.flatMap(({ ends }) => ends)
  );

  return new Map(
    known.flatMap(({ id }, at): ReadonlyArray<readonly [TurnId, TreePair]> => {
      const [before, after] = [trees[at * 2], trees[at * 2 + 1]];

      return before == null || after == null ? [] : [[id, { before, after }]];
    })
  );
};

/** A Turn that ran alone, with the paths it changed. */
interface Alone {
  readonly owner: SessionId;
  readonly pair: TreePair;
  readonly paths: ReadonlySet<string>;
}

const readAlone = async (
  root: string,
  worked: ReadonlyArray<Worked>
): Promise<ReadonlyMap<TurnId, Alone>> => {
  const pairs = await pairsOf(
    root,
    worked.map(({ turn }) => turn)
  );

  const paths = await pathsChanged(root, [...pairs.values()]);
  const byTurn = new Map([...pairs.keys()].map((id, at) => [id, new Set(paths[at])]));

  return new Map(
    worked.flatMap(({ owner, turn }): ReadonlyArray<readonly [TurnId, Alone]> => {
      const pair = pairs.get(turn.id);

      return pair === undefined
        ? []
        : [[turn.id, { owner, pair, paths: byTurn.get(turn.id) ?? new Set() }]];
    })
  );
};

type EditsOf = (turn: TurnId, path: string) => ReadonlyArray<LineEdit> | null;

interface Gathered {
  readonly worked: ReadonlyArray<Worked>;
  readonly alone: ReadonlyMap<TurnId, Alone>;
  readonly items: Items;
  /** The sessions whose own repository is another. */
  readonly away: ReadonlySet<SessionId>;
  /** Harness Subagents' items that started inside the window, though their Turn ended before it. */
  readonly late: ReadonlyArray<Pick<Worked, "record" | "owner">>;
}

/** Every session's evidence about `changed`; `editsOf` reads a lone Turn's change to a path. */
const evidenceOf = (
  request: AttributionRequest,
  { worked, alone, items, late, away }: Gathered,
  changed: ReadonlySet<string>,
  editsOf: EditsOf
): Evidence => {
  const { root, viewer, window } = request;
  const writers = new Map<SessionId, WriterBuilder>();
  const paths = new Map<string, PathOf>();
  const spelled = rootNames(root, viewer.session.cwd);

  const writerOf = (owner: SessionId) => {
    const writer = writers.get(owner) ?? new WriterBuilder();
    writers.set(owner, writer);

    return writer;
  };

  const pathOf = (cwd: string) => {
    const found = paths.get(cwd) ?? pathsUnder(root, cwd, changed);
    paths.set(cwd, found);

    return found;
  };

  const read = (record: SessionTurns, owner: SessionId, logs: ReadonlyArray<Worklog>) => {
    const { id, cwd } = record.session;
    const from = away.has(id) ? awayFrom(root, spelled, cwd) : null;

    for (const log of logs) writerOf(owner).read(log, { pathOf: pathOf(cwd), window, away: from });
  };

  for (const { owner, record, turn } of worked) {
    const lone = alone.get(turn.id);

    if (lone === undefined) {
      read(record, owner, items.get(turn.id) ?? []);
      continue;
    }

    // Paths that changed back or are gone count too: their text may have been moved.
    for (const path of lone.paths)
      writerOf(owner).add(path, {
        how: "turn",
        edits: editsOf(turn.id, path),
        at: windowOf(turn, turn),
      });
  }

  for (const { record, owner } of late)
    for (const { id } of earlierTurns(record, window))
      read(record, owner, startedIn(items.get(id) ?? [], window));

  const mine = writerOf(viewer.session.id).build();
  writers.delete(viewer.session.id);

  return { mine, others: new Map([...writers].map(([id, writer]) => [id, writer.build()])) };
};

/** What an earlier Turn's agents did since the window began: only those that outlived it. */
const startedIn = (logs: ReadonlyArray<Worklog>, window: Window): ReadonlyArray<Worklog> =>
  logs.flatMap(({ items, during }) => {
    const since = startedSince(items, window);

    return during.to > window.from || since.length > 0 ? [{ during, items: since }] : [];
  });

const names = (writer: Writer, changed: ReadonlySet<string>) =>
  writer.unseen.length > 0 ||
  writer.unlistedAfter.length > 0 ||
  [...writer.claims.keys()].some((path) => changed.has(path));

/**
 * Whether a writer left anything to weigh. A Teammate's diff counts a path that isn't among the
 * changes too, its text may have been moved, and a Turn still open, its next write isn't recorded.
 */
const matters = (writer: Writer, changed: ReadonlySet<string>, teammate: boolean) =>
  names(writer, changed) ||
  (teammate && (writer.claims.size > 0 || writer.unsettledFrom < Infinity));

/** Each lone Turn's own change to the contested paths, which say whose lines are whose. */
const loneEdits = async (
  root: string,
  alone: ReadonlyMap<TurnId, Alone>,
  contested: ReadonlyArray<string>
): Promise<EditsOf> => {
  const byTurn = new Map<TurnId, Awaited<ReturnType<typeof editsBetween>>>();

  for (const [id, { pair, paths }] of alone) {
    const both = contested.filter((path) => paths.has(path));

    if (both.length > 0) byTurn.set(id, await editsBetween(root, pair, both));
  }

  return (turn, path) => byTurn.get(turn)?.get(path) ?? null;
};

const FILE_MODES = new Set(["100644", "100755"]);

/** Only a regular file on both sides has lines of its own to undo. */
const hasLines = ({ before, after }: ChangedEntry) =>
  FILE_MODES.has(before.mode) && FILE_MODES.has(after.mode);

const decided = async (
  request: AttributionRequest,
  entries: ReadonlyMap<string, ChangedEntry>,
  evidenceWith: (editsOf: EditsOf) => Evidence,
  alone: ReadonlyMap<TurnId, Alone>
) => {
  const { root, before, after } = request;
  const changed = [...entries.keys()];
  const named = evidenceWith(() => null);
  const contested = contestedPaths(changed, named);

  const read = async (paths: ReadonlyArray<string>) => ({
    evidence: paths.length === 0 ? named : evidenceWith(await loneEdits(root, alone, paths)),
    diffs: await editsBetween(root, { before, after }, paths),
  });

  const compared = [...new Set([...contested, ...(request.teammate ? othersPaths(named) : [])])];
  const first = await read(compared);
  const own = request.teammate ? ownPaths(first.evidence, entries, first.diffs) : [];

  const { evidence, diffs } =
    own.length === 0 ? first : await read([...new Set([...compared, ...own])]);

  const weighed = verdicts(changed, evidence, diffs);

  // Before renames are followed, so none follows a file that is left out, and after, for those that did.
  const shown = (found: ReadonlyMap<string, Verdict>) =>
    request.teammate ? ownFilesOnly(found, evidence, entries, diffs) : found;

  const found = shown(weighed);

  return anyUnexplained(found)
    ? shown(followRenames(found, await renamesBetween(root, before, after)))
    : found;
};

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The trees and lists the verdicts come to. */
const built = async (
  { root, before, sessions }: AttributionRequest,
  entries: ReadonlyMap<string, ChangedEntry>,
  found: ReadonlyMap<string, Verdict>
): Promise<Attribution> => {
  const base = new Map<string, ChangedEntry["before"]>();
  const head = new Map<string, ChangedEntry["after"]>();
  const shared = new Map<string, ReadonlyArray<ChangedBy>>();
  const others: Array<OtherChange> = [];

  const named = (ids: ReadonlyArray<SessionId>): ReadonlyArray<ChangedBy> =>
    ids.map((sessionId) => ({
      sessionId,
      title: sessions.get(sessionId)?.session.title ?? "",
    }));

  for (const [path, entry] of entries) {
    const left = (by: ReadonlyArray<ChangedBy>) =>
      void others.push({ path, status: entry.status, by });

    const show = (by?: ReadonlyArray<SessionId>) => {
      head.set(path, entry.after);

      if (by !== undefined) shared.set(path, named(by));
    };

    await Verdict.$match(found.get(path) ?? Verdict.Unexplained(), {
      Own: () => show(),
      Shared: ({ by }) => show(by),
      Others: ({ by }) => left(named(by)),
      Unexplained: () => left([]),
      OwnEdits: async ({ edits, by }) => {
        if (!hasLines(entry)) return show(by);
        show();
        base.set(path, await undoneEntry(root, entry, edits));
      },
    });
  }

  return {
    root,
    base: await treeWith(root, before, base),
    head: await treeWith(root, before, head),
    shared,
    partly: new Set(base.keys()),
    others: others.toSorted((a, b) => compareText(a.path, b.path)),
  };
};

/** Null when nobody else can have changed anything here: the Turns' checkpoints are the answer. */
export const attribute = Effect.fn("git.attribute")(function* (request: AttributionRequest) {
  const { root, viewer, window } = request;
  const me = viewer.session.id;
  const nearbyTurns = yield* workedIn(request);
  const roots = new Set(nearbyTurns.map(({ record }) => record));
  const away = yield* git(() => elsewhere(root, roots));
  const foreign = ({ record }: Worked) => away.has(record.session.id);

  // Another's lone Turn needs no items: its checkpoints say what it changed.
  const contending = nearbyTurns.filter(
    (worked) => worked.owner !== me && (foreign(worked) || !ranAlone(worked, nearbyTurns, window))
  );

  const late = [...roots].map((record) => ({
    record,
    owner: ownerOf(request.sessions, record, me),
  }));

  const theirItems = yield* itemsOf(
    request,
    contending.map(({ turn }) => turn)
  );

  const wrote = thatWrote(nearbyTurns, theirItems, me, window, away);

  if (wrote.every(({ owner }) => owner === me)) return null;

  const entries = new Map(
    (yield* git(() => changedEntries(root, request.before, request.after))).map((entry) => [
      entry.path,
      entry,
    ])
  );

  const changed = new Set(entries.keys());

  const gather = Effect.fnUntraced(function* (worked: ReadonlyArray<Worked>) {
    const lone = worked.filter((turn) => !foreign(turn) && ranAlone(turn, worked, window));
    const alone = yield* git(() => readAlone(root, lone));

    const unread = [
      ...worked.flatMap(({ turn }) => (alone.has(turn.id) ? [] : [turn])),
      ...late.flatMap(({ record }) => earlierTurns(record, window)),
    ].filter(({ id }) => !theirItems.has(id));

    const items = new Map([...theirItems, ...(yield* itemsOf(request, unread))]);

    return { worked, alone, items, late, away } satisfies Gathered;
  });

  const first = yield* gather(wrote);
  const evidence = evidenceOf(request, first, changed, () => null);

  // Another repository's session that wrote nothing here, or a lone Turn that didn't, is no one to share with.
  const near = wrote.filter(
    (worked) =>
      worked.owner === me ||
      (!foreign(worked) && (first.alone.get(worked.turn.id)?.paths.size ?? 1) > 0) ||
      matters(
        evidence.others.get(worked.owner) ?? new WriterBuilder().build(),
        changed,
        request.teammate
      )
  );

  if (near.every(({ owner }) => owner === me)) return null;
  const gathered = near.length === wrote.length ? first : yield* gather(near);

  const found = yield* git(() =>
    decided(
      request,
      entries,
      (editsOf) => evidenceOf(request, gathered, changed, editsOf),
      gathered.alone
    )
  );

  return yield* git(() => built(request, entries, found));
});
