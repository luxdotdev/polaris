/**
 * Vulnerabilities on this Host (ADR 0123): commands decided under the store's commit lock
 * against the Workspace's book, and the reads and feed Clients and agent tools use.
 */
import {
  canonicalModel,
  CommandId,
  NotFound,
  RiskSummaryRef,
  type RiskFindingId,
  type RiskSummaryId,
  type SessionId,
  type Sweep,
  type Vulnerability,
  VulnerabilityFeedItem,
  type VulnerabilityId,
  type VulnerabilityImport,
  VulnerabilityList,
  type VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Clock, Context, Effect, Layer, Result, Stream } from "effect";
import { pairedSweeps, pairingVisibility, seenBook } from "../constellation/sweeps/index.ts";
import type { ServiceError } from "../services.ts";
import { CommitResult, EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import type { ReadModel } from "../store/model.ts";
import {
  emptyBook,
  isVulnerabilityEvent,
  listed,
  type VulnerabilityBook,
  workspaceOf,
} from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { decide } from "./decider.ts";
import { importOutcome, loadImport } from "./import/index.ts";

export interface VulnerabilityRequest {
  readonly workspaceId: WorkspaceId;
  readonly caller: VulnerabilityCaller;
  /** Makes a retry apply once; null for the Daemon's own changes. */
  readonly commandId: CommandId | null;
  readonly command: VulnerabilityCommand;
}

/** An Agent Session as a caller: its Workspace, and the Harness and Model it runs on now. */
export interface AgentCaller {
  readonly workspaceId: WorkspaceId;
  /** Where the session works: its import paths resolve against it. */
  readonly cwd: string;
  /** The Workspace's root; null when this Host no longer lists the Workspace. */
  readonly root: string | null;
  readonly caller: Extract<VulnerabilityCaller, { readonly _tag: "Agent" }>;
}

type Failure = VulnerabilityRefused | NotFound | ServiceError;

/** An import as an entry point asks for it (ENG-1087). */
export interface ImportRequest {
  readonly workspaceId: WorkspaceId;
  readonly caller: VulnerabilityCaller;
  readonly commandId: CommandId | null;
  readonly path: string;
  /** What a relative `path` resolves against; the Workspace's root when null. */
  readonly base: string | null;
  /** Where the path must lie; null for the user, who may import any path on the Host. */
  readonly roots: ReadonlyArray<string> | null;
}

const bookIn = (model: ReadModel, workspaceId: WorkspaceId): VulnerabilityBook =>
  model.vulnerabilities?.get(workspaceId) ?? emptyBook;

const missingWorkspace = (workspaceId: WorkspaceId) =>
  new NotFound({ what: "Workspace", id: workspaceId });

/** The book as a Client lists it: no merged-away record. */
export const listOf = (book: VulnerabilityBook) =>
  new VulnerabilityList({ vulnerabilities: listed(book), sweeps: [...book.sweeps.values()] });

const changed = <K, V>(before: ReadonlyMap<K, V>, after: ReadonlyMap<K, V>): ReadonlyArray<V> =>
  [...after].flatMap(([key, value]) => (before.get(key) === value ? [] : [value]));

const about =
  (workspaceId: WorkspaceId) =>
  (item: LiveItem): boolean =>
    LiveItem.$is("Event")(item) &&
    isVulnerabilityEvent(item.envelope.event) &&
    workspaceOf(item.envelope.event) === workspaceId;

export class Vulnerabilities extends Context.Service<
  Vulnerabilities,
  {
    /** Decide and commit one command; answers the Workspace's book after it. */
    readonly command: (request: VulnerabilityRequest) => Effect.Effect<VulnerabilityBook, Failure>;
    /**
     * Import a scanner's report as one finished Sweep, in one commit (ENG-1087): refused whole
     * when unreadable, oversized or malformed. The same report again changes nothing.
     */
    readonly importReport: (request: ImportRequest) => Effect.Effect<VulnerabilityImport, Failure>;
    /** `sessionId` as the caller of an agent tool; NotFound when this Host doesn't hold it. */
    readonly agent: (sessionId: SessionId) => Effect.Effect<AgentCaller, NotFound>;
    readonly book: (workspaceId: WorkspaceId) => Effect.Effect<VulnerabilityBook, NotFound>;
    /**
     * `book` as `sessionId` may see it: a pair's worker of a running paired Sweeps review Task
     * gets nothing only its sibling pairs produced (`pairingVisibility`).
     */
    readonly seenBy: (
      sessionId: SessionId,
      book: VulnerabilityBook
    ) => Effect.Effect<VulnerabilityBook>;
    /** The list, then the records each later change touched. */
    readonly watch: (workspaceId: WorkspaceId) => Stream.Stream<VulnerabilityFeedItem, NotFound>;
    /**
     * Link a Risk Finding on a fixing change to its Vulnerability: the Finding takes its
     * Severity in the same commit. For the Daemon and the user, never an agent. NotFound
     * unless the Workspace's summary holds the Finding.
     */
    readonly linkFinding: (link: {
      readonly workspaceId: WorkspaceId;
      readonly caller: VulnerabilityCaller;
      /** Makes a retry apply once; null for the Daemon's own links. */
      readonly commandId: CommandId | null;
      readonly vulnerabilityId: VulnerabilityId;
      readonly summaryId: RiskSummaryId;
      readonly findingId: RiskFindingId;
    }) => Effect.Effect<VulnerabilityBook, Failure>;
  }
>()("polaris/daemon/vulnerabilities/Vulnerabilities") {
  static readonly layer = Layer.effect(
    Vulnerabilities,
    Effect.gen(function* () {
      const store = yield* EventStore;

      const book = Effect.fnUntraced(function* (workspaceId: WorkspaceId) {
        const model = yield* store.model;

        if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);

        return bookIn(model, workspaceId);
      });

      const command = Effect.fnUntraced(function* (request: VulnerabilityRequest) {
        const at = new Date(yield* Clock.currentTimeMillis).toISOString();

        const result = yield* store.commit<VulnerabilityRefused | NotFound>({
          commandId: request.commandId,
          decide: (model) =>
            model.workspaces.has(request.workspaceId)
              ? decide(
                  {
                    book: bookIn(model, request.workspaceId),
                    workspaceId: request.workspaceId,
                    caller: request.caller,
                    at,
                    // The caller's pairing and what it may see, from the graphs this lock holds.
                    paired: pairedSweeps(
                      model.constellations,
                      VulnerabilityCaller.$is("Agent")(request.caller)
                        ? request.caller.sessionId
                        : null
                    ),
                  },
                  request.command
                )
              : Effect.fail(missingWorkspace(request.workspaceId)),
        });

        // A retried command changed nothing: answer the book as it stands.
        return yield* CommitResult.$match(result, {
          Committed: ({ model }) => Effect.succeed(bookIn(model, request.workspaceId)),
          Duplicate: () => book(request.workspaceId),
        });
      });

      const agent = Effect.fnUntraced(function* (sessionId: SessionId) {
        const model = yield* store.model;
        const session = model.sessions.get(sessionId)?.session;

        if (session === undefined)
          return yield* new NotFound({ what: "Agent session", id: sessionId });

        return {
          workspaceId: session.workspaceId,
          cwd: session.cwd,
          root: model.workspaces.get(session.workspaceId)?.path ?? null,
          caller: VulnerabilityCaller.Agent({
            sessionId,
            harness: session.harness,
            // What the session is set to run on: no driver reports the Model it ran on
            // (ENG-1099), so the rules count a default or an alias as unknown (`compareModels`).
            model: canonicalModel(session.model) === null ? null : session.model,
          }),
        };
      });

      const seenBy = (sessionId: SessionId, shown: VulnerabilityBook) =>
        Effect.map(store.model, (model) =>
          seenBook(pairingVisibility(model.constellations, sessionId), shown)
        );

      const watch = (workspaceId: WorkspaceId) =>
        Stream.unwrap(
          Effect.gen(function* () {
            // Subscribe before reading, so nothing committed in between is missed.
            const live = yield* store.subscribe({ filter: about(workspaceId) });
            let shown = yield* book(workspaceId);
            const first = VulnerabilityFeedItem.cases.Snapshot.make({ list: listOf(shown) });

            const updates = live.pipe(
              Stream.mapEffect(() =>
                Effect.map(store.model, (model) => {
                  const now = bookIn(model, workspaceId);

                  const vulnerabilities: ReadonlyArray<Vulnerability> = changed(
                    shown.vulnerabilities,
                    now.vulnerabilities
                  );

                  const sweeps: ReadonlyArray<Sweep> = changed(shown.sweeps, now.sweeps);

                  shown = now;

                  return { vulnerabilities, sweeps };
                })
              ),
              Stream.filterMap((change) =>
                change.vulnerabilities.length + change.sweeps.length === 0
                  ? Result.failVoid
                  : Result.succeed(VulnerabilityFeedItem.cases.Changed.make(change))
              )
            );

            return Stream.concat(Stream.succeed(first), updates);
          })
        );

      const linkFinding: Vulnerabilities["Service"]["linkFinding"] = (link) =>
        Effect.gen(function* () {
          const summary = yield* store.review.riskSummary(
            RiskSummaryRef.cases.ById.make({ summaryId: link.summaryId })
          );

          // Another Workspace's summary is not this caller's to change. A summary keeps its
          // Workspace and its Findings' ids, so this holds when the commit decides.
          const held =
            summary?.workspaceId === link.workspaceId &&
            summary.findings.some((f) => f.id === link.findingId);

          if (!held) return yield* new NotFound({ what: "Risk Finding", id: link.findingId });

          return yield* command({
            workspaceId: link.workspaceId,
            caller: link.caller,
            commandId: link.commandId,
            command: VulnerabilityCommand.LinkFinding({
              vulnerabilityId: link.vulnerabilityId,
              summaryId: link.summaryId,
              findingId: link.findingId,
            }),
          });
        });

      const importReport = Effect.fnUntraced(function* (request: ImportRequest) {
        const workspace = (yield* store.model).workspaces.get(request.workspaceId);

        if (workspace === undefined) return yield* missingWorkspace(request.workspaceId);

        const report = yield* loadImport({
          path: request.path,
          base: request.base ?? workspace.path,
          roots: request.roots,
          root: workspace.path,
        });

        const before = yield* book(request.workspaceId);

        const after = yield* command({
          workspaceId: request.workspaceId,
          caller: request.caller,
          // Keyed by content too: a retry applies once, a changed report under one key is new.
          commandId:
            request.commandId === null
              ? null
              : CommandId.make(`${request.commandId}:${report.source.digest.slice(0, 16)}`),
          command: VulnerabilityCommand.Import({ report }),
        });

        const outcome = importOutcome(before, after, report.source.digest, report.skipped);

        // The commit records the Sweep, or found it recorded: it is in the book after.
        return outcome ?? (yield* Effect.die(new Error("The import's Sweep is not in the book")));
      });

      return Vulnerabilities.of({ command, importReport, agent, book, seenBy, watch, linkFinding });
    })
  );
}
