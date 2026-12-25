/**
 * The attribution rule against what really happened (ADR 0153): two Agent Sessions and an unseen
 * writer change files a line at a time, leaving the evidence a Harness and the Daemon would.
 */
import { expect } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { type LineEdit, type PlacedEdit, withoutEdits } from "./edits.ts";
import { type Diffs, type Left, ownFilesOnly } from "./ownFiles.ts";
import {
  type Claim,
  contestedPaths,
  type Evidence,
  Verdict,
  verdicts,
  type Writer,
} from "./verdicts.ts";

const PATHS = ["a.ts", "b.ts"];

const SLOTS = 6;

const other = SessionId.make("s-other");

const blind = SessionId.make("s-blind");

/** A file as fixed places for a line, each empty or holding one, so its true diff is known. */
type File = ReadonlyArray<string | null>;

type Tree = ReadonlyMap<string, File>;

type Seen = "me" | "them";

type Who = Seen | "unseen";

const put = (tree: Tree, path: string, slot: number, line: string | null): Tree =>
  new Map(tree).set(path, tree.get(path)!.with(slot, line));

/** Neighbouring changes with no kept line between them are one edit, as in git's `-U0`. */
const diffOf = (before: File, after: File): ReadonlyArray<PlacedEdit> => {
  const edits: Array<PlacedEdit> = [];
  let [oldAt, newAt] = [0, 0];
  let removed: Array<string> = [];
  let added: Array<string> = [];

  const close = () => {
    if (removed.length + added.length > 0)
      edits.push({
        removed,
        added,
        oldLines: removed.length,
        newLines: added.length,
        oldStart: removed.length === 0 ? oldAt : oldAt - removed.length + 1,
        newStart: added.length === 0 ? newAt : newAt - added.length + 1,
      });
    [removed, added] = [[], []];
  };

  for (const [slot, was] of before.entries()) {
    const now = after[slot] ?? null;

    if (was !== null && was === now) close();

    if (was !== null) oldAt++;

    if (now !== null) newAt++;

    if (was === now) continue;

    if (was !== null) removed.push(was);

    if (now !== null) added.push(now);
  }

  close();

  return edits;
};

const textOf = (file: File) => file.flatMap((line) => (line === null ? [] : `${line}\n`)).join("");

const write = gen.record({
  path: gen.constantFrom(...PATHS),
  slot: gen.int({ min: 0, max: SLOTS - 1 }),
  remove: gen.bool(),
});

const step = gen.record({
  who: gen.constantFrom<Who>("me", "them", "unseen"),
  command: gen.bool(),
  named: gen.bool(),
  write,
  during: gen.array(write, { maxLength: 2 }),
  meanwhile: gen.array(write, { maxLength: 1 }),
});

const steps = gen.array(step, { minLength: 1, maxLength: 8 });

interface Write {
  readonly path: string;
  readonly slot: number;
  readonly remove: boolean;
}

interface Step {
  readonly who: Who;
  /** A command's tree diff also holds `during`: what the other's file tools wrote as it ran. */
  readonly command: boolean;
  /** The Daemon knew only the names of the files the command changed. */
  readonly named: boolean;
  readonly write: Write;
  readonly during: ReadonlyArray<Write>;
  /** What the unseen writer did while the command ran. */
  readonly meanwhile: ReadonlyArray<Write>;
}

/**
 * `nobody`: the unseen writer has no session. `session`: it is one whose shell commands leave no
 * record of what they wrote, only of when they ran. `running`: its first command hasn't ended, so
 * nothing of it is recorded but that its Turn is open.
 */
type Unseen = "nobody" | "session" | "running";

/** Plays the steps, answering the trees, the evidence and who really wrote each line there is. */
const play = (script: ReadonlyArray<Step>, unseen: Unseen = "nobody") => {
  const before: Tree = new Map(
    PATHS.map((path) => [
      path,
      Array.from({ length: SLOTS }, (_, slot) => (slot % 3 === 2 ? null : `${path} ${slot}`)),
    ])
  );

  const claims = { me: new Map<string, Array<Claim>>(), them: new Map<string, Array<Claim>>() };
  const wrote = new Map<string, Who>();
  /** The paths anyone but the other session's file tools wrote. */
  const notTheirTools = new Set<string>();
  /** The steps during which the unseen writer wrote; a step is a unit of time. */
  const unseenAt = new Set<number>();
  let tree = before;
  let count = 0;

  const claim = (who: Seen, path: string, made: Claim) =>
    claims[who].set(path, [...(claims[who].get(path) ?? []), made]);

  const make = (who: Who, { path, slot, remove }: Write, tool = false): LineEdit => {
    if (who !== "them" || !tool) notTheirTools.add(path);
    const was = tree.get(path)![slot] ?? null;
    const line = remove && was !== null ? null : `line ${count++}`;
    tree = put(tree, path, slot, line);
    wrote.set(`${path} ${slot}`, who);

    return { removed: was === null ? [] : [was], added: line === null ? [] : [line] };
  };

  const fileTool = (who: Seen, made: Write) =>
    claim(who, made.path, { how: "edit", edits: [make(who, made, true)] });

  const command = (who: Seen, { named, write: made, during, meanwhile }: Step, at: number) => {
    const start = tree;
    make(who, made);

    for (const next of during) fileTool(who === "me" ? "them" : "me", next);

    for (const next of meanwhile) {
      make("unseen", next);
      unseenAt.add(at);
    }

    for (const path of PATHS) {
      const edits = diffOf(start.get(path)!, tree.get(path)!);

      if (edits.length > 0)
        claim(who, path, {
          how: "command",
          edits: named ? null : edits,
          at: { from: at, to: at + 1 },
        });
    }
  };

  for (const [at, step] of script.entries()) {
    if (step.who === "unseen") {
      make(step.who, step.write);
      unseenAt.add(at);
    } else if (step.command) command(step.who, step, at);
    else fileTool(step.who, step.write);
  }

  const changed = PATHS.filter((path) => diffOf(before.get(path)!, tree.get(path)!).length > 0);

  const writer = (made: Writer["claims"], during: Iterable<number> = []): Writer => ({
    claims: made,
    unlistedAfter: [],
    unseen: [...during].map((at) => ({ from: at, to: at + 1 })),
    unsettledFrom: Infinity,
  });

  const others = new Map<SessionId, Writer>();

  if (claims.them.size > 0) others.set(other, writer(claims.them));

  if (unseen === "session" && unseenAt.size > 0) others.set(blind, writer(new Map(), unseenAt));

  if (unseen === "running" && unseenAt.size > 0)
    others.set(blind, { ...writer(new Map()), unsettledFrom: Math.min(...unseenAt) });
  const evidence: Evidence = { mine: writer(claims.me), others };

  const diffsOf = (paths: ReadonlyArray<string>): Diffs =>
    new Map(paths.map((path) => [path, diffOf(before.get(path)!, tree.get(path)!)]));

  /** The lines there now that `who` wrote. */
  const linesBy = (who: Who, path: string) =>
    tree
      .get(path)!
      .flatMap((line, slot) =>
        line !== null && line !== before.get(path)![slot] && wrote.get(`${path} ${slot}`) === who
          ? [line]
          : []
      );

  return {
    before,
    tree,
    changed,
    evidence,
    linesBy,
    notTheirTools,
    diffs: diffsOf(changed),
    found: verdicts(changed, evidence, diffsOf(contestedPaths(changed, evidence))),
  };
};

/** The lines a verdict shows as this session's, when it says they're nobody else's. */
const claimed = (verdict: Verdict, all: ReadonlyArray<string>): ReadonlyArray<string> | null =>
  Verdict.$match(verdict, {
    Own: () => all,
    OwnEdits: ({ edits }) => edits.flatMap((edit) => edit.added),
    Shared: () => null,
    Others: () => [],
    Unexplained: () => [],
  });

const patched = steps.map((script) => script.map((one) => ({ ...one, named: false })));

/** Each changed file with its verdict, and the lines it shows as this session's alone. */
const shownBy = ({ changed, found, tree }: ReturnType<typeof play>) =>
  changed.map((path) => {
    const verdict = found.get(path)!;
    const all = tree.get(path)!.filter((line) => line !== null);

    return { path, verdict, shown: claimed(verdict, all) };
  });

propTest(
  "a line this session wrote is always shown",
  property(patched, (script, trial) => {
    const played = play(script);

    for (const { path, verdict, shown } of shownBy(played)) {
      trial.collect(verdict._tag);

      if (shown !== null)
        for (const line of played.linesBy("me", path)) expect(shown).toContain(line);
    }
  })
    .cover("Own", 5)
    .cover("OwnEdits", 5)
    .cover("Shared", 5)
    .cover("Others", 5)
);

propTest(
  "a line another session wrote is never shown as only this one's",
  property(patched, (script) => {
    const played = play(script);

    for (const { path, shown } of shownBy(played)) {
      const theirs = played.linesBy("them", path).filter((line) => shown?.includes(line));

      expect(theirs).toEqual([]);
    }
  })
);

propTest(
  "a file only another session's file tools wrote isn't shown, though a command here ran meanwhile",
  property(steps, (script) => {
    const played = play(script);

    for (const { path, verdict } of shownBy(played))
      if (!played.notTheirTools.has(path)) expect(verdict._tag).toBe("Others");
  })
);

propTest(
  "a file no evidence names is listed as nobody's, and only such a file",
  property(steps, (script) => {
    const played = play(script);
    const { mine, others } = played.evidence;

    for (const { path, verdict } of shownBy(played)) {
      const named = mine.claims.has(path) || others.get(other)?.claims.has(path) === true;

      expect(Verdict.$is("Unexplained")(verdict)).toBe(!named);
    }
  })
);

propTest(
  "with no evidence of another's, every file this session's evidence names is its own",
  property(steps, (script) => {
    const played = play(
      script
        .filter(({ who }) => who !== "them")
        .map((one) => ({ ...one, during: [], meanwhile: [] }))
    );

    for (const { path, verdict } of shownBy(played))
      expect(Verdict.$is("Own")(verdict)).toBe(played.evidence.mine.claims.has(path));
  })
);

propTest(
  "undoing this session's edits leaves the file as the others left it",
  property(patched, (script) => {
    const played = play(script);

    for (const { path, verdict } of shownBy(played)) {
      if (!Verdict.$is("OwnEdits")(verdict)) continue;

      const undone = withoutEdits(
        textOf(played.before.get(path)!),
        textOf(played.tree.get(path)!),
        verdict.edits
      ).split("\n");

      for (const line of played.linesBy("them", path)) expect(undone).toContain(line);
      expect(played.linesBy("me", path).filter((line) => undone.includes(line))).toEqual([]);
    }
  })
);

/** What a Teammate reads of each changed file (`ownFilesOnly`). */
const readByTeammate = (played: ReturnType<typeof play>) => {
  const left: Left = new Map(
    played.changed.map((path) => [
      path,
      { status: played.tree.get(path)!.some((line) => line !== null) ? "modified" : "deleted" },
    ])
  );

  return ownFilesOnly(played.found, played.evidence, left, played.diffs);
};

propTest(
  "a Teammate reads whole files of this session's or nothing, and never another session's line",
  property(steps, (script, trial) => {
    const played = play(script);

    for (const [path, verdict] of readByTeammate(played)) {
      trial.collect(verdict._tag);
      expect(["Own", "Others", "Unexplained"]).toContain(verdict._tag);

      if (Verdict.$is("Own")(verdict)) expect(played.linesBy("them", path)).toEqual([]);
    }
  })
    .cover("Own", 5)
    .cover("Others", 5)
);

propTest(
  "a Teammate reads every file of a session that had the checkout to itself",
  property(steps, (script) => {
    const played = play(
      script
        .filter(({ who }) => who !== "them")
        .map((one) => ({ ...one, during: [], meanwhile: [] }))
    );

    expect(readByTeammate(played)).toEqual(played.found);
  })
);

propTest(
  "nor any line of a session whose writes were never recorded",
  property(steps, (script, trial) => {
    const played = play(script, "session");

    for (const [path, verdict] of readByTeammate(played)) {
      trial.collect(verdict._tag);

      if (Verdict.$is("Own")(verdict))
        expect([...played.linesBy("them", path), ...played.linesBy("unseen", path)]).toEqual([]);
    }
  })
    .cover("Own", 5)
    .cover("Others", 5)
);

const recorded = gen.constantFrom<Unseen>("session", "running");

propTest(
  "what only a command here saw change is marked when another may have written it meanwhile",
  property(gen.record({ script: steps, unseen: recorded }), ({ script, unseen }, trial) => {
    const played = play(
      script.filter(({ who }) => who !== "unseen"),
      unseen
    );

    for (const { path, verdict, shown } of shownBy(played)) {
      const claims = played.evidence.mine.claims.get(path) ?? [];
      const theirs = played.linesBy("unseen", path).filter((line) => shown?.includes(line));

      if (!claims.every(({ how }) => how === "command")) continue;
      trial.collect(verdict._tag);

      if (Verdict.$is("Own")(verdict)) expect(theirs).toEqual([]);
    }
  })
    .cover("Own", 1)
    .cover("Shared", 5)
);

propTest(
  "a session with file-tool edits on record and a command still running is named too",
  property(steps, (script) => {
    const { changed, diffs, evidence } = play(script.filter(({ who }) => who !== "unseen"));
    const theirs = evidence.others.get(other);

    if (theirs === undefined) return;
    const others = new Map([[other, { ...theirs, unsettledFrom: 0 }]]);

    for (const [path, verdict] of verdicts(changed, { ...evidence, others }, diffs)) {
      const claims = evidence.mine.claims.get(path) ?? [];

      if (claims.length > 0 && claims.every(({ how }) => how === "command"))
        expect(["Shared", "Others"]).toContain(verdict._tag);
    }
  })
);
