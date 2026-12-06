import { readGroup, writeGroup } from "../settings/index.ts";
/**
 * Auto-archive (ENG-384): an hourly sweep archives Dormant sessions that have gone the Host's
 * `afterDays` without activity, through the same `ArchiveSession` dispatch as the user's.
 * Pinned sessions, Reviewer and walkthrough sessions, and sessions in an open Constellation stay,
 * as do sessions with a Turn still marked working, which Archive refuses. Followers (`follow`) run
 * in the same sweep with the same settings: completed Constellations archive this way (ENG-1259).
 */
import { join } from "node:path";
import {
  AutoArchiveSettings,
  Command,
  CommandId,
  type Constellation,
  DEFAULT_AUTO_ARCHIVE_DAYS,
  FileError,
  type SessionId,
} from "@polaris/protocol";
import { Clock, Context, Duration, Effect, Layer, Ref, Schedule, Scope, Semaphore } from "effect";
import { paths } from "../paths.ts";
import { type ReadModel, type SessionRecord, workingTurn } from "../store/model.ts";
import { Dispatcher } from "./dispatch.ts";
import { EngineConfig, EngineRuntime } from "./runtime.ts";

/** Who the archive reads as in the log: Polaris, not a Client device. */
export const AUTO_ARCHIVE_DEVICE = "Polaris (auto-archive)";

export const DEFAULT_SETTINGS = AutoArchiveSettings.make({ afterDays: DEFAULT_AUTO_ARCHIVE_DAYS });

const DAY_MS = 24 * 60 * 60 * 1000;

const loadSettings = (path: string) => Effect.sync(() => readGroup(path, "sessions.autoArchive"));

const saveSettings = (path: string, settings: AutoArchiveSettings) =>
  Effect.try({
    try: () => writeGroup(path, "sessions.autoArchive", settings),
    catch: (cause) =>
      new FileError({
        path,
        code: "EIO",
        message: `Could not save host settings: ${String(cause)}`,
      }),
  });

/** What the sweep reads of the model: the sessions, and who each Constellation holds. */
export interface ArchiveView {
  readonly sessions: ReadModel["sessions"];
  readonly constellations: ReadonlyMap<
    string,
    {
      readonly graph: Pick<Constellation, "state" | "leadSessionId"> & {
        readonly attempts: ReadonlyArray<{ readonly sessionId: SessionId }>;
      };
    }
  >;
}

/** Sessions a Constellation still needs: its Lead and its workers, until it completes. */
export const inOpenConstellation = (
  model: Pick<ArchiveView, "constellations">
): ReadonlySet<SessionId> => {
  const held = new Set<SessionId>();

  for (const { graph } of model.constellations.values()) {
    if (graph.state === "completed" || graph.state === "archived") continue;
    held.add(graph.leadSessionId);

    for (const attempt of graph.attempts) held.add(attempt.sessionId);
  }

  return held;
};

/** The sessions to archive now, oldest activity first. */
export const dueForArchive = (
  model: ArchiveView,
  settings: AutoArchiveSettings,
  now: number
): ReadonlyArray<SessionRecord> => {
  if (settings.afterDays === null) return [];
  const cutoff = now - settings.afterDays * DAY_MS;
  const held = inOpenConstellation(model);

  return [...model.sessions.values()]
    .filter(
      (record) =>
        record.session.state === "dormant" &&
        record.session.pinnedAt == null &&
        record.session.origin == null &&
        !held.has(record.session.id) &&
        workingTurn(record) === undefined &&
        Date.parse(record.session.updatedAt) <= cutoff
    )
    .toSorted((a, b) => Date.parse(a.session.updatedAt) - Date.parse(b.session.updatedAt));
};

/** A sibling sweep on the same settings and timer; `now` is the sweep's clock. */
export type ArchiveFollower = (settings: AutoArchiveSettings, now: number) => Effect.Effect<void>;

const make = Effect.gen(function* () {
  const rt = yield* EngineRuntime;
  const { dispatch } = yield* Dispatcher;
  const config = yield* EngineConfig;
  const path = config.autoArchiveSettingsPath ?? join(paths().root, "auto-archive-settings.json");
  const current = yield* Ref.make(yield* loadSettings(path));
  const serial = yield* Semaphore.make(1);
  const followers = new Set<ArchiveFollower>();

  /** Keyed by the session's last activity: a repeat replays the receipt, an Unarchive starts over. */
  const archive = (record: SessionRecord) =>
    dispatch({
      commandId: CommandId.make(`auto-archive:${record.session.id}:${record.session.updatedAt}`),
      command: Command.cases.ArchiveSession.make({
        sessionId: record.session.id,
        deleteMergedBranch: false,
      }),
      deviceLabel: AUTO_ARCHIVE_DEVICE,
    }).pipe(
      // A refusal is the session's state, not a fault: the next sweep tries again.
      Effect.catchTag("CommandRejected", (error) =>
        Effect.logDebug(`auto-archive skipped ${record.session.id}: ${error.reason}`)
      ),
      Effect.catchCause((cause) => Effect.logWarning("auto-archive failed", cause))
    );

  const sweep = serial.withPermits(1)(
    Effect.gen(function* () {
      const settings = yield* Ref.get(current);
      const now = yield* Clock.currentTimeMillis;
      const due = dueForArchive(yield* rt.store.model, settings, now);

      yield* Effect.forEach(due, archive, { discard: true });

      if (due.length > 0) yield* Effect.logInfo(`auto-archived ${due.length} dormant sessions`);

      for (const follower of followers) yield* follower(settings, now);
    })
  );

  const follow = (follower: ArchiveFollower) =>
    Effect.gen(function* () {
      followers.add(follower);
      yield* Effect.addFinalizer(() => Effect.sync(() => followers.delete(follower)));
      yield* Effect.forkIn(sweep, rt.engineScope);
    });

  const interval = config.autoArchiveSweepInterval;

  const start =
    interval === null
      ? Effect.void
      : sweep.pipe(
          Effect.repeat(Schedule.spaced(interval ?? Duration.hours(1))),
          Effect.forkIn(rt.engineScope),
          Effect.asVoid
        );

  const setSettings = (settings: AutoArchiveSettings) =>
    Effect.gen(function* () {
      yield* saveSettings(path, settings);
      yield* Ref.set(current, settings);
      yield* Effect.forkIn(sweep, rt.engineScope);
    });

  return AutoArchive.of({ start, settings: Ref.get(current), setSettings, follow });
});

export class AutoArchive extends Context.Service<
  AutoArchive,
  {
    /** Sweep now, then every hour. */
    readonly start: Effect.Effect<void>;
    readonly settings: Effect.Effect<AutoArchiveSettings>;
    /** Saves the settings on the Host and sweeps with them at once. */
    readonly setSettings: (settings: AutoArchiveSettings) => Effect.Effect<void, FileError>;
    /** Runs `follower` in every sweep while the caller's scope lives, starting with one now. */
    readonly follow: (follower: ArchiveFollower) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("polaris/daemon/engine/AutoArchive") {
  static readonly layer = Layer.effect(AutoArchive, make);
}
