/** Commands that overlap edits and slow snapshots: a recorded tree is one the command passed on. */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TurnItem } from "@polaris/protocol";
import { Effect } from "effect";
import { CommandCodes } from "./commandCode.ts";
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
  | { readonly op: "finish"; readonly id: Id }
  | { readonly op: "again"; readonly id: Id }
  | { readonly op: "edit" }
  | { readonly op: "settle" };

/** One run of a command: what the test knows of it, and what was last recorded. */
interface Run {
  readonly name: string;
  /** The tree as it ended; null while it runs. */
  ended: string | null;
  output: string;
  recorded: { output: string; tree: string | null | undefined } | null;
}

interface App {
  readonly cwd: string;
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
  run.recorded = { output: item.output, tree: item.ranOn?.tree };
};

const complete = async (app: App, run: Run) => {
  const item = passedItem(app.cwd, { id: run.name, output: run.output });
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

  if (action.op === "settle") {
    await app.tree.settle();

    return;
  }

  if (action.op === "start") {
    const run: Run = {
      name: `${action.id}${app.all.length}`,
      ended: null,
      output: "",
      recorded: null,
    };

    app.runs.set(action.id, run);
    app.all.push(run);
    const item = commandItem(app.cwd, { id: run.name });
    await Effect.runPromise(app.codes.seen(workerModel(app.cwd), of(item)));

    return;
  }

  const run = app.runs.get(action.id)!;

  if (action.op === "finish") run.ended = treeId(app.tree.version);

  run.output += ".";
  await complete(app, run);
};

const daemon = host<App, Act, null, Snap>({
  open: (ctx) => {
    const at = join(ctx.dataDir, "tree");
    mkdirSync(at, { recursive: true });
    const tree = new HeldTree();

    return {
      cwd: realpathSync.native(at),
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

type State = Record<Id, "idle" | "running" | "finished">;

const IDS: ReadonlyArray<Id> = ["a", "b"];

export default test<Act, State, { daemon: typeof daemon }>({
  id: "command-code",
  maxSteps: 16,
  hosts: { daemon },
  state: () => ({ a: "idle", b: "idle" }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "edit" }),
    choice<Act>({ op: "settle" }, 4),
    ...IDS.flatMap((id): Choice<Act>[] => {
      if (w.state[id] === "running") return [choice<Act>({ op: "finish", id }, 2)];
      const start = choice<Act>({ op: "start", id }, 2);

      return w.state[id] === "finished" ? [start, choice<Act>({ op: "again", id })] : [start];
    }),
  ],
  act(w, action) {
    if (action.op === "start") w.state[action.id] = "running";

    if (action.op === "finish") w.state[action.id] = "finished";
    w.hosts.daemon.send(action);
  },
  check(w) {
    for (const run of w.snapshots.daemon) {
      if (run.recorded === null) continue;
      const { output, tree } = run.recorded;

      expect(output, "a-late-tree-keeps-the-newest-item").toEqual(run.output);

      if (tree != null)
        expect(tree, "a-recorded-tree-is-the-one-it-ended-on").toEqual(run.ended ?? "");
    }
  },
});
