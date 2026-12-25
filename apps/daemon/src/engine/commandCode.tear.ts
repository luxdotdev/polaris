/**
 * Commands that overlap edits, slow snapshots and a link re-pointed under them: a recorded tree is
 * one the command passed on, and a recorded directory the one the link led to as it started.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { CommandCodes } from "./commandCode.ts";
import { CommandPlaces } from "./commandPlaces.ts";
import {
  commandItem,
  HeldTree,
  passedItem,
  treeId,
  TURN,
  WORKER,
  workerModel,
} from "./commandCode.testing.ts";

type Id = "a" | "b";

type Act =
  | { readonly op: "start"; readonly id: Id }
  /** A command shown before its Harness says where it starts, and then told, as it starts. */
  | { readonly op: "announce"; readonly id: Id }
  | { readonly op: "tell"; readonly id: Id }
  | { readonly op: "finish"; readonly id: Id }
  | { readonly op: "again"; readonly id: Id }
  | { readonly op: "edit" }
  /** The link commands are sent to leads to the other directory from now on. */
  | { readonly op: "relink" }
  | { readonly op: "settle" };

/** One run of a command: what the test knows of it, and what was last recorded. */
interface Run {
  readonly name: string;
  /** Where the link led as it started; null while it is only announced. */
  startedIn: string | null;
  /** Its driver resolves the directory, not the Daemon. */
  readonly told: boolean;
  /** The tree as it ended; null while it runs. */
  ended: string | null;
  output: string;
  recorded: {
    output: string;
    realCwd: string | null | undefined;
    root: string | undefined;
    tree: string | null | undefined;
  } | null;
}

interface App {
  readonly cwd: string;
  readonly elsewhere: string;
  readonly link: string;
  /** Where the link leads: the worktree or elsewhere. */
  leadsTo: string;
  readonly places: CommandPlaces;
  readonly tree: HeldTree;
  readonly codes: CommandCodes;
  readonly runs: Map<Id, Run>;
  readonly all: Array<Run>;
  readonly late: Array<Promise<void>>;
}

type Snap = ReadonlyArray<Run>;

const of = (item: TurnItem) => ({ sessionId: WORKER, turnId: TURN, item });

const asKept = (item: TurnItem) => ({ item, redactText: (text: string) => text });

const record = (run: Run, item: TurnItem) => {
  if (!TurnItem.guards.CommandExecution(item)) throw new Error("expected a command");
  run.recorded = {
    output: item.output,
    realCwd: item.realCwd,
    root: item.ranOn?.root,
    tree: item.ranOn?.tree,
  };
};

/** The item as the Daemon records it: a Harness names the link, and some what it led to. */
const located = (app: App, run: Run, command: ReturnType<typeof commandItem>) => {
  const { realCwd: _known, ...item } = command;
  const said = run.told ? { realCwd: run.startedIn } : {};

  return Effect.runPromise(
    app.places.located(WORKER, TurnItem.cases.CommandExecution.make({ ...item, ...said }))
  );
};

const seen = async (app: App, run: Run) => {
  const item = await located(app, run, commandItem(app.link, { id: run.name }));
  await Effect.runPromise(app.codes.seen(workerModel(app.cwd), of(item)));
};

/** Windows won't rename over a directory link, so an old one is moved aside first. */
const pointLink = (link: string, to: string) => {
  if (existsSync(link)) renameSync(link, `${link}-${randomUUID()}`);
  symlinkSync(to, link, "junction");
};

const complete = async (app: App, run: Run) => {
  const item = await located(app, run, passedItem(app.link, { id: run.name, output: run.output }));
  const asked = app.tree.asked;

  const done = await Effect.runPromise(
    app.codes.completed(workerModel(app.cwd), of(item), asKept(item))
  );

  record(run, done.item);

  if (done.late === null) return;
  let over = false;

  const recordAgain = (again: TurnItem | null) => {
    over = true;

    if (again !== null) record(run, again);
  };

  app.late.push(Effect.runPromise(done.late).then(recordAgain));

  // The tree after is asked for off the event's path: an edit that comes next comes after that.
  while (!over && app.tree.asked === asked) await Bun.sleep(1);
};

const act = async (app: App, action: Act) => {
  if (action.op === "edit") {
    app.tree.version++;

    return;
  }

  if (action.op === "relink") {
    app.leadsTo = app.leadsTo === app.cwd ? app.elsewhere : app.cwd;
    pointLink(app.link, app.leadsTo);

    return;
  }

  if (action.op === "settle") {
    await app.tree.settle();

    return;
  }

  if (action.op === "start" || action.op === "announce") {
    const told = action.op === "announce";

    const run: Run = {
      name: `${action.id}${app.all.length}`,
      startedIn: told ? null : app.leadsTo,
      told,
      ended: null,
      output: "",
      recorded: null,
    };

    app.runs.set(action.id, run);
    app.all.push(run);
    await seen(app, run);

    return;
  }

  const run = app.runs.get(action.id)!;

  if (action.op === "tell") {
    run.startedIn = app.leadsTo;
    await seen(app, run);

    return;
  }

  if (action.op === "finish") run.ended = treeId(app.tree.version);

  run.output += ".";
  await complete(app, run);
};

const daemon = host<App, Act, null, Snap>({
  open: (ctx) => {
    const at = join(ctx.dataDir, "tree");
    const other = join(ctx.dataDir, "elsewhere");
    mkdirSync(at, { recursive: true });
    mkdirSync(other, { recursive: true });
    const tree = new HeldTree();
    const cwd = realpathSync.native(at);
    const link = join(ctx.dataDir, "link");
    pointLink(link, cwd);

    return {
      cwd,
      elsewhere: realpathSync.native(other),
      link,
      leadsTo: cwd,
      places: new CommandPlaces(),
      tree,
      codes: new CommandCodes(tree.snapshots, 1),
      runs: new Map(),
      all: [],
      late: [],
    };
  },
  act: async (app, action) => {
    await act(app, action);

    return null;
  },
  observe: (app) => structuredClone(app.all),
  close: async (app) => {
    while (app.tree.pending > 0) await app.tree.settle();
    await Promise.all(app.late);
  },
});

type State = Record<Id, "idle" | "announced" | "running" | "finished">;

const IDS: ReadonlyArray<Id> = ["a", "b"];

export default test<Act, State, { daemon: typeof daemon }>({
  id: "command-code",
  maxSteps: 16,
  hosts: { daemon },
  state: () => ({ a: "idle", b: "idle" }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "edit" }),
    choice<Act>({ op: "relink" }),
    choice<Act>({ op: "settle" }, 4),
    ...IDS.flatMap((id): Choice<Act>[] => {
      if (w.state[id] === "running") return [choice<Act>({ op: "finish", id }, 2)];

      if (w.state[id] === "announced") return [choice<Act>({ op: "tell", id }, 2)];
      const start = [choice<Act>({ op: "start", id }), choice<Act>({ op: "announce", id })];

      return w.state[id] === "finished" ? [...start, choice<Act>({ op: "again", id })] : start;
    }),
  ],
  act(w, action) {
    if (action.op === "start" || action.op === "tell") w.state[action.id] = "running";

    if (action.op === "announce") w.state[action.id] = "announced";

    if (action.op === "finish") w.state[action.id] = "finished";
    w.hosts.daemon.send(action);
  },
  check(w) {
    for (const run of w.snapshots.daemon) {
      if (run.recorded === null) continue;
      const { output, realCwd, root, tree } = run.recorded;

      expect(realCwd ?? "", "a-directory-is-the-one-it-started-in").toEqual(run.startedIn ?? "");

      if (root !== undefined)
        expect(root, "code-is-read-where-it-started").toEqual(run.startedIn ?? "");

      expect(output, "a-late-tree-keeps-the-newest-item").toEqual(run.output);

      if (tree != null)
        expect(tree, "a-recorded-tree-is-the-one-it-ended-on").toEqual(run.ended ?? "");
    }
  },
});
