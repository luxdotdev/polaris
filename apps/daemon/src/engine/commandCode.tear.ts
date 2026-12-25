/**
 * Commands that overlap edits, slow snapshots and a link re-pointed under them: a recorded tree is
 * one the command passed on, a recorded directory the one the link led to as it started, and the
 * newest run that may have been in the worktree decides a claim's receipt.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TurnItem } from "@polaris/protocol";
import { Effect, Exit, Layer, Result, Scope } from "effect";
import {
  codes,
  completed,
  lookupReceipt,
  seeded,
  turn,
} from "../constellation/claimDraft.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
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
  /** The same command sent from elsewhere, changing to the link itself. */
  | { readonly op: "visit"; readonly id: Id }
  /** A command shown before its Harness says where it starts, and then told, as it starts. */
  | { readonly op: "announce"; readonly id: Id }
  | { readonly op: "tell"; readonly id: Id }
  | { readonly op: "finish"; readonly id: Id; readonly passed: boolean }
  | { readonly op: "again"; readonly id: Id }
  /** A claim names the command, whichever of its runs that means. */
  | { readonly op: "claim" }
  | { readonly op: "edit" }
  /** The link commands are sent to leads to the other directory from now on. */
  | { readonly op: "relink" }
  | { readonly op: "settle" };

/** One run of a command: what the test knows of it, and what was last recorded. */
interface Run {
  readonly name: string;
  /** Where the link led as it started; null while it is only announced. */
  startedIn: string | null;
  /** Where it ran: where it started, unless it changed to where the link led. */
  ranIn: string | null;
  readonly visits: boolean;
  /** Its driver resolves the directory, not the Daemon. */
  readonly told: boolean;
  /** The tree as it ended; null while it runs. */
  ended: string | null;
  passed: boolean;
  output: string;
  recorded: {
    output: string;
    realCwd: string | null | undefined;
    ranIn: string | undefined;
    root: string | undefined;
    tree: string | null | undefined;
  } | null;
}

interface Claim {
  /** The item the receipt names, or why it is refused. */
  readonly receipt: string | undefined;
  readonly expected: string;
}

interface App {
  readonly store: EventStore["Service"];
  readonly scope: Scope.Closeable;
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
  /** The runs that ended, as they did. */
  readonly over: Array<Run>;
  readonly claims: Array<Claim>;
  readonly late: Array<Promise<void>>;
}

interface Snap {
  readonly runs: ReadonlyArray<Run>;
  readonly claims: ReadonlyArray<Claim>;
}

const of = (item: TurnItem) => ({ sessionId: WORKER, turnId: TURN, item });

const asKept = (item: TurnItem) => ({ item, redactText: (text: string) => text });

const record = async (app: App, run: Run, item: TurnItem) => {
  if (!TurnItem.guards.CommandExecution(item)) throw new Error("expected a command");
  run.recorded = {
    output: item.output,
    realCwd: item.realCwd,
    ranIn: item.ranIn,
    root: item.ranOn?.root,
    tree: item.ranOn?.tree,
  };

  await Effect.runPromise(
    app.store.commit({ commandId: null, decide: () => Effect.succeed([completed(TURN, item)]) })
  );
};

/** The item as the Daemon records it: a Harness names the link, and some what it led to. */
const located = (app: App, run: Run, command: ReturnType<typeof commandItem>) => {
  const { realCwd: _known, ...item } = command;
  const said = run.told ? { realCwd: run.startedIn } : {};

  return Effect.runPromise(
    app.places.located(WORKER, TurnItem.cases.CommandExecution.make({ ...item, ...said }))
  );
};

const sentTo = (app: App, run: Run) => (run.visits ? app.elsewhere : app.link);

/** What Claude Code shortens: the row names the command alone. */
const sentAs = (app: App, run: Run) =>
  run.visits ? { sentCommand: `cd '${app.link}' && bun test` } : {};

const seen = async (app: App, run: Run) => {
  const fields = { id: run.name, ...sentAs(app, run) };
  const item = await located(app, run, commandItem(sentTo(app, run), fields));
  await Effect.runPromise(app.codes.seen(workerModel(app.cwd), of(item)));

  await Effect.runPromise(
    app.store.publishEphemeral(
      LiveItem.ItemProgress({ sessionId: WORKER, turnId: TURN, item, subagentId: null })
    )
  );
};

/** What the newest run that may have been in the worktree says of a claim. */
const expectedReceipt = (app: App) => {
  const running = app.all.some(
    (run) => run.ended === null && (run.visits || run.ranIn !== app.elsewhere)
  );

  if (running) return "E-RECEIPT-UNKNOWN";
  const newest = app.over.findLast((run) => run.ranIn === app.cwd);

  if (newest === undefined) return "E-RECEIPT-UNKNOWN";

  return newest.passed ? newest.name : "E-RECEIPT-FAILED";
};

const claim = async (app: App) => {
  const receipt = await Effect.runPromise(
    Effect.result(lookupReceipt(app.store, { command: "bun test" }, app.cwd))
  );

  app.claims.push({
    receipt: Result.match(receipt, {
      onFailure: (error) => codes(error)[0],
      onSuccess: ({ itemId }) => itemId,
    }),
    expected: expectedReceipt(app),
  });
};

/** Windows won't rename over a directory link, so an old one is moved aside first. */
const pointLink = (link: string, to: string) => {
  if (existsSync(link)) renameSync(link, `${link}-${randomUUID()}`);
  symlinkSync(to, link, "junction");
};

const complete = async (app: App, run: Run) => {
  const failed = run.passed ? {} : { exitCode: 1, status: "failed" as const };
  const fields = { id: run.name, output: run.output, ...sentAs(app, run), ...failed };
  const item = await located(app, run, passedItem(sentTo(app, run), fields));
  const asked = app.tree.asked;

  const done = await Effect.runPromise(
    app.codes.completed(workerModel(app.cwd), of(item), asKept(item))
  );

  await record(app, run, done.item);

  if (done.late === null) return;
  let over = false;

  const recordAgain = async (again: TurnItem | null) => {
    over = true;

    if (again !== null) await record(app, run, again);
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

  if (action.op === "claim") {
    await claim(app);

    return;
  }

  if (action.op === "settle") {
    await app.tree.settle();

    return;
  }

  if (action.op === "start" || action.op === "announce" || action.op === "visit") {
    const told = action.op === "announce";
    const visits = action.op === "visit";
    const startedIn = visits ? app.elsewhere : app.leadsTo;

    const run: Run = {
      name: `${action.id}${app.all.length}`,
      startedIn: told ? null : startedIn,
      ranIn: told ? null : app.leadsTo,
      visits,
      told,
      ended: null,
      passed: false,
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
    run.ranIn = app.leadsTo;
    await seen(app, run);

    return;
  }

  if (action.op === "finish") {
    run.ended = treeId(app.tree.version);
    run.passed = action.passed;
    app.over.push(run);
  }

  run.output += ".";
  await complete(app, run);
};

const daemon = host<App, Act, null, Snap>({
  open: async (ctx) => {
    const at = join(ctx.dataDir, "tree");
    const other = join(ctx.dataDir, "elsewhere");
    mkdirSync(at, { recursive: true });
    mkdirSync(other, { recursive: true });
    const tree = new HeldTree();
    const cwd = realpathSync.native(at);
    const link = join(ctx.dataDir, "link");
    pointLink(link, cwd);
    const scope = await Effect.runPromise(Scope.make());

    const store = await Effect.runPromise(
      seeded([turn(TURN, 0)], "codex").pipe(
        Effect.provide(
          await Effect.runPromise(Layer.buildWithScope(EventStore.layerSqlite(":memory:"), scope))
        )
      )
    );

    return {
      store,
      scope,
      cwd,
      elsewhere: realpathSync.native(other),
      link,
      leadsTo: cwd,
      places: new CommandPlaces(),
      tree,
      codes: new CommandCodes(tree.snapshots, 1),
      runs: new Map(),
      all: [],
      over: [],
      claims: [],
      late: [],
    };
  },
  act: async (app, action) => {
    await act(app, action);

    return null;
  },
  observe: (app) => structuredClone({ runs: app.all, claims: app.claims }),
  close: async (app) => {
    while (app.tree.pending > 0) await app.tree.settle();
    await Promise.all(app.late);
    await Effect.runPromise(Scope.close(app.scope, Exit.void));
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
    choice<Act>({ op: "claim" }, 2),
    ...IDS.flatMap((id): Choice<Act>[] => {
      if (w.state[id] === "running")
        return [
          choice<Act>({ op: "finish", id, passed: true }, 2),
          choice<Act>({ op: "finish", id, passed: false }),
        ];

      if (w.state[id] === "announced") return [choice<Act>({ op: "tell", id }, 2)];

      const start = [
        choice<Act>({ op: "start", id }),
        choice<Act>({ op: "visit", id }),
        choice<Act>({ op: "announce", id }),
      ];

      return w.state[id] === "finished" ? [...start, choice<Act>({ op: "again", id })] : start;
    }),
  ],
  act(w, action) {
    if (action.op === "start" || action.op === "visit" || action.op === "tell")
      w.state[action.id] = "running";

    if (action.op === "announce") w.state[action.id] = "announced";

    if (action.op === "finish") w.state[action.id] = "finished";
    w.hosts.daemon.send(action);
  },
  check(w) {
    for (const { receipt, expected } of w.snapshots.daemon.claims)
      expect(receipt, "the-newest-run-in-the-worktree-decides").toEqual(expected);

    for (const run of w.snapshots.daemon.runs) {
      if (run.recorded === null) continue;
      const { output, realCwd, ranIn, root, tree } = run.recorded;

      expect(realCwd ?? "", "a-directory-is-the-one-it-started-in").toEqual(run.startedIn ?? "");

      expect(ranIn, "a-run-is-recorded-where-it-ran").toEqual(run.ranIn ?? "");

      if (root !== undefined) expect(root, "code-is-read-where-it-ran").toEqual(run.ranIn ?? "");

      expect(output, "a-late-tree-keeps-the-newest-item").toEqual(run.output);

      if (tree != null)
        expect(tree, "a-recorded-tree-is-the-one-it-ended-on").toEqual(run.ended ?? "");
    }
  },
});
