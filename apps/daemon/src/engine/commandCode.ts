/**
 * The code a Constellation's commands ran on (ADR 0011): the working tree's git tree as a command
 * starts and as it passes. Only a worker's worktree and a Lead's merge target and Claims are read.
 */
import { realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { type SessionId, TurnItem, type TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import { isWithin } from "../files/fs.ts";
import {
  type CommandSnapshots,
  commandSnapshots,
  type TreesAround,
} from "../git/commandSnapshots.ts";
import { integrationBranch } from "../constellation/leadCheckout.ts";
import { isReadOnlyCommand } from "../harness/readOnlyCommand.ts";
import { logRedactedError } from "../secrets/liveRedaction.ts";
import type { ServiceError } from "../services.ts";
import type { ReadModel } from "../store/model.ts";
import { commandDirectories, sentText } from "./commandDirectories.ts";
import type { EngineRuntime } from "./runtime.ts";
import { ranForConstellation } from "./supervisor.worktrees.ts";

type Command = Extract<TurnItem, { readonly _tag: "CommandExecution" }>;

type RanOn = NonNullable<Command["ranOn"]>;

interface Item {
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly item: TurnItem;
}

/** The tree as a command started; null while it is still read, or when it couldn't be. */
interface Before {
  tree: string | null;
}

interface Started {
  /** What said where it runs: an end that says otherwise leaves that unknown. */
  readonly text: string;
  readonly realCwd: string | null;
  /** Where it runs, resolved as it started: `CommandExecution.ranIn`. */
  readonly ranIn: string | null;
  /** Null when the command isn't snapshotted: elsewhere, or a background run named twice. */
  readonly root: string | null;
  /** Null when the Harness's own hooks snapshot around the command (ADR 0117). */
  readonly before: Before | null;
}

/** Two background runs of one command: the call that collects one doesn't say which. */
const EITHER: Started = { text: "", realCwd: null, ranIn: null, root: null, before: null };

const saidBy = (item: Command) => item.sentCommand ?? item.command;

const startsAs = (start: Started, item: Command) =>
  start.text === saidBy(item) && start.realCwd === (item.realCwd ?? null);

/** `placeOf`, as it was when the command started. */
const placedAt = ({ ranIn, root }: Started) =>
  ranIn === null ? null : { root: ranIn, inside: root !== null };

/** How long a completed command waits for its tree; one later than that completes again with it. */
const COMMAND_CODE_WAIT_MS = 400;

/** How long a hook that may never come (its Turn was interrupted) is waited for. */
const HOOK_WAIT_MS = 10_000;

/** Commands that never ended, and passes that may complete again, are forgotten past this many. */
const MAX_KEPT = 256;

const keep = <A>(map: Map<string, A>, key: string, value: A) => {
  map.delete(key);
  map.set(key, value);

  if (map.size > MAX_KEPT) map.delete(map.keys().next().value!);
};

const UNTOLD: TreesAround = { before: null, after: null };

/** `work`, or `instead` after `ms`. */
const within = async <A, B>(work: Promise<A>, ms: number, instead: B): Promise<A | B> => {
  const late = Promise.withResolvers<B>();
  const giveUp = () => late.resolve(instead);
  const timer = setTimeout(giveUp, ms);

  try {
    return await Promise.race([work, late.promise]);
  } finally {
    clearTimeout(timer);
  }
};

const none = () => null;

const resolved = (path: string) => realpath(path).catch(none);

const present = <A>(values: ReadonlyArray<A | null>) =>
  values.flatMap((value) => (value === null ? [] : [value]));

/** `path` resolved, null unless it is a directory: a `cd` to anything else stays where it was. */
const resolvedDirectory = async (path: string) => {
  const real = await resolved(path);

  return real !== null && (await stat(real)).isDirectory() ? real : null;
};

/** `<repo>.worktrees/<id>/integration`, wherever the repository is. */
const integrationIn = (directory: string, id: string) => {
  const place = join(sep, id, "integration");
  const at = `${directory}${sep}`.indexOf(`${place}${sep}`);

  return at === -1 ? [] : [directory.slice(0, at + place.length)];
};

/**
 * The checkouts whose code a session's checks can be about, null outside a Constellation. A Lead
 * has none when its Attempts run on other Hosts and no directory is in the integration checkout.
 */
const checkoutsOf = (
  model: ReadModel,
  { sessionId, turnId }: Item,
  directories: ReadonlyArray<string>
) => {
  const record = model.sessions.get(sessionId);

  if (record === undefined) return null;

  if (record.turns.find((turn) => turn.id === turnId)?.workerAttemptId != null)
    return [record.session.cwd];

  const led = [...model.constellations.values()].filter(
    ({ graph }) => graph.leadSessionId === sessionId
  );

  if (led.length === 0) return null;

  return led.flatMap(({ graph }) => {
    const target =
      graph.leadBranch === integrationBranch(graph.id)
        ? directories.flatMap((directory) => integrationIn(directory, graph.id))
        : [graph.leadCheckout ?? record.session.cwd];

    const claimed = graph.attempts.filter(
      ({ state, hostId }) => hostId === graph.hostId && (state === "working" || state === "review")
    );

    return [...target, ...claimed.map(({ worktree }) => worktree)];
  });
};

/** The checkout a command stayed in, or the directory it left them for; null when unclear. */
const placeOf = async (model: ReadModel, of: Item, item: Command) => {
  const named = commandDirectories(sentText(item), item.realCwd ?? null);

  if (named === null) return null;
  const directories = present(await Promise.all(named.map(resolvedDirectory)));
  const first = directories[0];

  if (first === undefined || directories.length < named.length) return null;
  const checkouts = checkoutsOf(model, of, directories);

  if (checkouts === null) return null;
  const roots = present(await Promise.all(checkouts.map(resolved)));

  const root = roots
    .toSorted((a, b) => b.length - a.length)
    .find((checkout) => isWithin(checkout, first));

  // Started elsewhere: it ran there, unless it went on into a checkout.
  if (root === undefined)
    return directories.some((directory) => roots.some((checkout) => isWithin(checkout, directory)))
      ? null
      : { root: first, inside: false };

  return directories.every((directory) => isWithin(root, directory))
    ? { root, inside: true }
    : null;
};

const passed = (item: Command) =>
  item.status === "completed" && item.exitCode === 0 && item.processFinished !== false;

const withPlace = (item: TurnItem, ranIn: string | null | undefined): TurnItem =>
  ranIn == null || !TurnItem.guards.CommandExecution(item)
    ? item
    : TurnItem.cases.CommandExecution.make({ ...item, ranIn });

const withCode = (item: TurnItem, ranOn: RanOn | undefined): TurnItem =>
  ranOn === undefined || !TurnItem.guards.CommandExecution(item)
    ? item
    : TurnItem.cases.CommandExecution.make({ ...item, ranOn });

/** A completed item as the log keeps it, redacted, and that redaction for what is read later. */
export interface Kept {
  readonly item: TurnItem;
  readonly redactText: (text: string) => string;
}

interface Completed {
  readonly item: TurnItem;
  readonly late: Effect.Effect<TurnItem | null> | null;
}

export class CommandCodes {
  private readonly started = new Map<string, Started>();
  private readonly known = new Map<string, RanOn>();
  /** Where each ended command ran, for when it completes again; null when that isn't known. */
  private readonly places = new Map<string, string | null>();
  /** Passes recorded without their tree, as they were last recorded. */
  private readonly waiting = new Map<string, TurnItem>();

  constructor(
    private readonly snapshots: CommandSnapshots = commandSnapshots,
    private readonly waitMs = COMMAND_CODE_WAIT_MS
  ) {}

  private readonly key = ({ sessionId }: Item, id: string) => `${sessionId}\0${id}`;

  /**
   * A command is running: its tree before is asked for, and nothing waits for it. A later update
   * may say where it runs, or say it better, but the tree before is only read once for a checkout.
   */
  seen(model: ReadModel, of: Item): Effect.Effect<void> {
    const { item } = of;

    if (!TurnItem.guards.CommandExecution(item)) return Effect.void;
    const key = this.key(of, item.id);
    const known = this.started.get(key);

    if (
      item.origin === "user" ||
      item.status !== "running" ||
      item.command === "" ||
      (known !== undefined && startsAs(known, item)) ||
      isReadOnlyCommand(item.command) ||
      !ranForConstellation(model, of)
    )
      return Effect.void;

    return Effect.promise(async () => {
      // A text that can't be read, nested past the stack, leaves where it ran unknown.
      const place = await placeOf(model, of, item).catch(none);
      const root = place?.inside === true ? place.root : null;

      keep(this.started, key, {
        text: saidBy(item),
        realCwd: item.realCwd ?? null,
        ranIn: place?.root ?? null,
        root,
        before: root === null ? null : this.beforeIn(model, of, root, known),
      });
    });
  }

  /** Once a command was said to start somewhere, a tree first asked for later may be too late. */
  private beforeIn(model: ReadModel, of: Item, root: string, known: Started | undefined) {
    if (known !== undefined && (known.ranIn !== null || known.realCwd !== null))
      return known.root === root ? known.before : { tree: null };

    return this.hooked(model, of, root) ? null : this.before(root);
  }

  private before(root: string): Before {
    const before: Before = { tree: null };

    const settle = (tree: string | null) => {
      before.tree = tree;
    };

    void this.snapshots.current(root).then(settle);

    return before;
  }

  /** Claude Code's hooks hold a command for the tree before it, while the tree is a quick one. */
  private hooked(model: ReadModel, { sessionId }: Item, root: string) {
    const session = model.sessions.get(sessionId)?.session;

    return (
      session?.harness === "claude" &&
      isWithin(root, session.cwd) &&
      this.snapshots.modeOf(session.cwd) === "patches"
    );
  }

  private async read(
    model: ReadModel,
    of: Item,
    item: Command,
    start: Started | undefined
  ): Promise<RanOn | undefined> {
    // Read before anything is waited for: a tree that comes after the command ended isn't before it.
    const early = start?.before?.tree ?? null;

    const place =
      start !== undefined && startsAs(start, item)
        ? placedAt(start)
        : await placeOf(model, of, item);

    if (place === null) return undefined;
    const { root } = place;

    if (!place.inside) return { root, tree: null };

    if (start?.root !== root) return undefined;

    const { before, after } =
      start.before === null
        ? await within(
            this.snapshots.around(item.id) ?? Promise.resolve(UNTOLD),
            HOOK_WAIT_MS,
            UNTOLD
          )
        : { before: early, after: early && (await this.snapshots.current(root)) };

    if (before === null || after === null) return undefined;

    return { root, tree: before === after ? after : null };
  }

  /** How the command started; a background run's start is its launch, not the call that waited. */
  private take(of: Item, { id, command, backgroundTaskId }: Command) {
    const own = this.key(of, id);
    const launched = this.key(of, `launched:${command}`);
    const start = this.started.get(backgroundTaskId == null ? own : launched);
    this.started.delete(own);

    if (backgroundTaskId != null) this.started.delete(launched);

    return start;
  }

  /** The call returned while its process runs on: its start waits for the call that collects it. */
  private launched(of: Item, item: Command) {
    const own = this.key(of, item.id);
    const start = this.started.get(own);
    this.started.delete(own);

    if (start === undefined) return;
    const key = this.key(of, `launched:${item.command}`);
    keep(this.started, key, this.started.has(key) ? EITHER : start);
  }

  /**
   * Where an ended command ran, as its start resolved it. A Harness may set a background task's id
   * on the launch itself, whose start is then its own.
   */
  private ranIn(of: Item, item: Command, redactText: Kept["redactText"]) {
    const launched =
      item.backgroundTaskId == null
        ? undefined
        : this.started.get(this.key(of, `launched:${item.command}`));

    const start = launched ?? this.started.get(this.key(of, item.id));

    if (start === undefined || start.ranIn === null || !startsAs(start, item)) return null;

    // A directory that can't be named in the log can't be told from another one there.
    return redactText(start.ranIn) === start.ranIn ? start.ranIn : null;
  }

  /**
   * A command completed: `kept` with the code it passed on, and `late` when that comes after the
   * wait, for the item to complete again with; null once it isn't needed. Both are redacted as
   * of the completion: a secret may stop being live during the wait (ADR 0089).
   */
  completed(
    model: ReadModel,
    of: Item,
    { item: said, redactText }: Kept
  ): Effect.Effect<Completed> {
    const { item } = of;

    if (
      !TurnItem.guards.CommandExecution(item) ||
      item.origin === "user" ||
      !ranForConstellation(model, of)
    )
      return Effect.succeed({ item: said, late: null });
    const key = this.key(of, item.id);
    const again = this.places.has(key);

    if (!again) keep(this.places, key, this.ranIn(of, item, redactText));
    const kept = withPlace(said, this.places.get(key));
    const known = this.known.get(key);

    if (known !== undefined) return Effect.succeed({ item: withCode(kept, known), late: null });

    if (!passed(item)) {
      if (item.processFinished === false) this.launched(of, item);
      else this.take(of, item);

      return Effect.succeed({ item: kept, late: null });
    }

    // Completing again while its tree is still read: `late` records this newer item.
    if (this.waiting.has(key)) {
      this.waiting.set(key, kept);

      return Effect.succeed({ item: kept, late: null });
    }

    // Nothing more is known of where it ran than when it first completed.
    if (again) return Effect.succeed({ item: kept, late: null });
    const start = this.take(of, item);

    return Effect.promise(async () => {
      const unread = () => undefined;

      const remember = (read: RanOn | undefined) => {
        if (read === undefined) return undefined;
        const ranOn = { ...read, root: redactText(read.root) };
        keep(this.known, key, ranOn);

        return ranOn;
      };

      const settled = this.read(model, of, item, start).catch(unread).then(remember);

      const first = await within(settled, this.waitMs, "late" as const);

      if (first !== "late") return { item: withCode(kept, first), late: null };
      keep(this.waiting, key, kept);

      const newest = (ranOn: RanOn | undefined) => {
        const latest = this.waiting.get(key);
        this.waiting.delete(key);

        return ranOn === undefined || latest === undefined ? null : withCode(latest, ranOn);
      };

      const late = settled.then(newest);

      return { item: kept, late: Effect.promise(() => late) };
    });
  }
}

/** Completes a command again with the code it passed on, once that is read, off the event's path. */
export const recordLate = (
  rt: EngineRuntime["Service"],
  late: Effect.Effect<TurnItem | null>,
  record: (item: TurnItem) => Effect.Effect<unknown, ServiceError>
) =>
  late.pipe(
    Effect.flatMap((item) => (item === null ? Effect.void : record(item))),
    Effect.catchCause(logRedactedError("recording what a command ran on failed")),
    Effect.forkIn(rt.engineScope)
  );
