/** The Vulnerabilities implementation (`service.ts`), loaded when the service is first built. */
import {
  canonicalModel,
  CommandId,
  NotFound,
  RiskSummaryRef,
  type Sweep,
  type SessionId,
  type Vulnerability,
  VulnerabilityFeedItem,
  type VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Result, Stream } from "effect";
import { pairedSweeps, pairingVisibility, seenBook } from "../constellation/sweeps/index.ts";
import { CommitResult, EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import type { ReadModel } from "../store/model.ts";
import {
  emptyBook,
  isVulnerabilityEvent,
  type VulnerabilityBook,
  workspaceOf,
} from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { decide } from "./decider.ts";
import { importOutcome, loadImport } from "./import/index.ts";
import {
  type ImportRequest,
  listOf,
  Vulnerabilities,
  type VulnerabilityRequest,
} from "./service.ts";

const bookIn = (model: ReadModel, workspaceId: WorkspaceId): VulnerabilityBook =>
  model.vulnerabilities?.get(workspaceId) ?? emptyBook;

const missingWorkspace = (workspaceId: WorkspaceId) =>
  new NotFound({ what: "Workspace", id: workspaceId });

const changed = <K, V>(before: ReadonlyMap<K, V>, after: ReadonlyMap<K, V>): ReadonlyArray<V> =>
  [...after].flatMap(([key, value]) => (before.get(key) === value ? [] : [value]));

const about =
  (workspaceId: WorkspaceId) =>
  (item: LiveItem): boolean =>
    LiveItem.$is("Event")(item) &&
    isVulnerabilityEvent(item.envelope.event) &&
    workspaceOf(item.envelope.event) === workspaceId;

export const VulnerabilitiesLive = Layer.effect(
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
