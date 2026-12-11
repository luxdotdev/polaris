/** The Vulnerabilities implementation (`service.ts`), loaded when the service is first built. */
import {
  canonicalModel,
  checkoutOfBook,
  CommandId,
  DomainEvent,
  type EventEnvelope,
  NotFound,
  RiskSummaryRef,
  type Sweep,
  type SessionId,
  type Vulnerability,
  type VulnerabilityCheckout,
  VulnerabilityFeedItem,
  type VulnerabilityRefused,
  type WorkspaceId,
  type WorktreeId,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Option, Result, Stream } from "effect";
import { enclosingLoop } from "../constellation/loop/model.ts";
import {
  CrossBookAccess,
  crossBookAccess,
  pairedSweeps,
  pairingVisibility,
  visibilitySession,
} from "../constellation/sweeps/index.ts";
import { CommitResult, EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import type { ReadModel } from "../store/model.ts";
import {
  emptyBook,
  isVulnerabilityEvent,
  type VulnerabilityBook,
  workspaceOf,
} from "../store/vulnerabilities.ts";
import { loopBaseline } from "./baseline.ts";
import { fullBookListing, listBooks, selectBooks, sweepHomesOf } from "./books.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import {
  checkHoldingBookBudgets,
  confinedCrossBook,
  resolveHomeTarget,
  scopeOfBookKey,
  stampWrittenFrom,
} from "./crossBookCommand.ts";
import { decide } from "./decider.ts";
import { answerOf, asLead, leadOutsideCommit, leadProjection } from "./leadDismissal.ts";
import { importOutcome, loadImport } from "./import/index.ts";
import { pairBook } from "./pairBook.ts";
import { unchangedCode } from "./preExisting.ts";
import {
  checkoutBook,
  checkoutOf,
  type CheckoutScope,
  checkoutWorker,
  loopOriginOf,
  relatedSweeps,
  sameCheckout,
  sessionCheckout,
} from "./scope.ts";
import { heldProjection, heldVisibility } from "./seenBooks.ts";
import {
  type ImportRequest,
  listOf,
  Vulnerabilities,
  type VulnerabilityRequest,
} from "./service.ts";
import { loadKnownWorktrees, watchSelectedBooks } from "./watchSelected.ts";

const bookIn = (model: ReadModel, workspaceId: WorkspaceId): VulnerabilityBook =>
  model.vulnerabilities?.get(workspaceId) ?? emptyBook;

const missingWorkspace = (workspaceId: WorkspaceId) =>
  new NotFound({ what: "Workspace", id: workspaceId });

const worktreeOf = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  worktreeId: WorktreeId | undefined
) => {
  if (worktreeId === undefined) return Effect.succeed(undefined);
  const worktree = model.worktrees.get(worktreeId);

  return worktree?.workspaceId === workspaceId
    ? Effect.succeed(
        worktree.path === model.workspaces.get(workspaceId)?.path ? undefined : worktree
      )
    : Effect.fail(new NotFound({ what: "Worktree", id: worktreeId }));
};

const scopedBook = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  checkout: CheckoutScope,
  sessionId: SessionId | null
) =>
  checkoutBook(
    bookIn(model, workspaceId),
    checkout,
    sessionId === null ? undefined : relatedSweeps(model, workspaceId, sessionId, checkout)
  );

const callerSession = (caller: VulnerabilityRequest["caller"]) =>
  VulnerabilityCaller.$is("Agent")(caller) ? caller.sessionId : null;

const classification = (
  model: ReadModel,
  request: VulnerabilityRequest,
  sessionId: SessionId | null
) =>
  Effect.gen(function* () {
    const { command, workspaceId } = request;

    const locations = VulnerabilityCommand.$is("Record")(command)
      ? command.draft.locations
      : VulnerabilityCommand.$is("Import")(command)
        ? command.report.records.flatMap((record) => record.draft.locations)
        : [];

    if (
      locations.length === 0 ||
      sessionId === null ||
      model.workspaces.get(workspaceId)?.isGitRepo !== true
    )
      return undefined;
    yield* sessionCheckout(model, workspaceId, sessionId);
    const context = checkoutWorker(model, workspaceId, sessionId);

    if (context === undefined) return undefined;
    const { graph, attempt } = context;
    const loop = enclosingLoop(graph.tasks, attempt.taskId);
    const baseline = loop === undefined ? undefined : loopBaseline(graph, loop.id);

    const pinned =
      baseline?.complete && baseline.review !== undefined
        ? [baseline.review, ...baseline.acceptedChanges]
        : undefined;

    if (loop !== undefined && pinned === undefined) return undefined;

    return yield* unchangedCode(
      attempt.worktree,
      baseline?.review?.base ?? attempt.base,
      locations,
      pinned
    ).pipe(Effect.timeoutOption("4 seconds"), Effect.map(Option.getOrUndefined));
  });

const changed = <K, V>(before: ReadonlyMap<K, V>, after: ReadonlyMap<K, V>): ReadonlyArray<V> =>
  [...after].flatMap(([key, value]) => (before.get(key) === value ? [] : [value]));

const about =
  (workspaceId: WorkspaceId, worktreeId?: WorktreeId) =>
  (item: LiveItem): boolean => {
    if (!LiveItem.$is("Event")(item)) return false;
    const { event } = item.envelope;

    if (DomainEvent.guards.WorktreeRemoved(event))
      return event.workspaceId === workspaceId && event.worktreeId === worktreeId;

    if (DomainEvent.guards.WorktreeDetected(event))
      return event.worktree.workspaceId === workspaceId && event.worktree.id === worktreeId;

    return isVulnerabilityEvent(event) && workspaceOf(event) === workspaceId;
  };

export const VulnerabilitiesLive = Layer.effect(
  Vulnerabilities,
  Effect.gen(function* () {
    const store = yield* EventStore;

    const book = Effect.fnUntraced(function* (workspaceId: WorkspaceId, worktreeId?: WorktreeId) {
      const model = yield* store.model;

      if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
      const selected = yield* worktreeOf(model, workspaceId, worktreeId);

      return scopedBook(model, workspaceId, checkoutOf(model, workspaceId, selected?.id), null);
    });

    const agentBookAt = Effect.fnUntraced(function* (
      model: ReadModel,
      workspaceId: WorkspaceId,
      sessionId: SessionId
    ) {
      if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
      const checkout = yield* sessionCheckout(model, workspaceId, sessionId);

      return scopedBook(model, workspaceId, checkout, sessionId);
    });

    const agentBook = (workspaceId: WorkspaceId, sessionId: SessionId) =>
      Effect.flatMap(store.model, (model) => agentBookAt(model, workspaceId, sessionId));

    const command = Effect.fnUntraced(function* (request: VulnerabilityRequest) {
      const { workspaceId } = request;

      // ADR 0146: a Lead caller exists only inside the commit (`asLead`), never as a request's.
      if (VulnerabilityCaller.$is("Lead")(request.caller)) return yield* leadOutsideCommit();
      const sessionId = callerSession(request.caller);
      const snapshot = yield* store.model;
      const preExisting = yield* classification(snapshot, request, sessionId);
      const at = new Date(yield* Clock.currentTimeMillis).toISOString();
      const importing = VulnerabilityCommand.$is("Import")(request.command);

      const target = (model: ReadModel, staged: ReadonlyArray<EventEnvelope> = []) =>
        Effect.gen(function* () {
          if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
          const all = bookIn(model, workspaceId);

          if (request.book !== undefined) {
            const picked = yield* selectBooks(model, workspaceId, checkoutOfBook(request.book));

            return {
              checkout: scopeOfBookKey(request.book),
              all,
              scoped: picked.book,
              writtenFrom: undefined,
            };
          }

          if (request.home !== undefined)
            return yield* resolveHomeTarget(store, model, request, sessionId, all, staged);

          const checkout =
            sessionId === null
              ? checkoutOf(
                  model,
                  workspaceId,
                  (yield* worktreeOf(model, workspaceId, request.worktreeId))?.id
                )
              : yield* sessionCheckout(model, workspaceId, sessionId);

          const scoped = importing
            ? checkoutBook(all, checkout)
            : scopedBook(model, workspaceId, checkout, sessionId);

          // ADR 0146: an agent that is no pair writes without what running Rounds hold.
          const projection =
            sessionId === null
              ? undefined
              : yield* heldProjection(store, model, workspaceId, sessionId, all, scoped, staged);

          return { checkout, all, scoped, projection, writtenFrom: undefined };
        });

      const result = yield* store.commit<VulnerabilityRefused | NotFound>({
        commandId: request.commandId,
        decide: (model, _protect, staged) =>
          Effect.gen(function* () {
            const aimed = yield* target(model, staged);
            const { checkout, all, scoped, writtenFrom } = aimed;

            const paired = pairedSweeps(
              model.constellations,
              sessionId === null ? null : visibilitySession(model, sessionId)
            );

            // ADR 0146: an agent's Dismiss is a Lead's, bound to its seats here, under the lock.
            const lead = yield* asLead(model, workspaceId, request.caller, request.command, all);

            const projection =
              lead !== undefined
                ? yield* leadProjection(store, model, workspaceId, sessionId, all, staged)
                : VulnerabilityCommand.$is("StartSweep")(request.command)
                  ? undefined
                  : paired.visibility.sides.length === 0
                    ? "projection" in aimed
                      ? aimed.projection
                      : undefined
                    : yield* pairBook(
                        store,
                        paired.visibility,
                        scoped,
                        all.sweeps,
                        workspaceId,
                        model.sequence,
                        staged
                      );

            const decided = yield* decide(
              {
                book: lead?.book ?? scoped,
                projection,
                workspaceId,
                ...checkout,
                loopOrigin:
                  paired.pairing === null &&
                  (VulnerabilityCommand.$is("StartSweep")(request.command) || importing)
                    ? loopOriginOf(model, workspaceId, sessionId, checkout)
                    : null,
                numbers: {
                  sweep: all.sweeps.size + 1,
                  vulnerability: all.vulnerabilities.size + 1,
                },
                preExisting,
                caller: lead?.caller ?? request.caller,
                at,
                paired,
              },
              request.command
            );

            const stamped = stampWrittenFrom(decided, writtenFrom);

            const budgetError = checkHoldingBookBudgets(
              model,
              workspaceId,
              all,
              scoped,
              checkout,
              stamped,
              at,
              importing ? "E-IMPORT" : "E-TOO-LARGE",
              {
                crossBook: writtenFrom !== undefined,
                command: request.command,
                paired: paired.visibility.sides.length > 0,
              }
            );

            if (budgetError !== null) return yield* budgetError;

            return stamped;
          }),
      });

      const current = yield* CommitResult.$match(result, {
        Committed: ({ model }) => Effect.succeed(model),
        Duplicate: () => store.model,
      });

      const after = yield* target(current);

      return answerOf(request.caller, request.command, after.all, after.scoped);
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

    const seenBy = Effect.fnUntraced(function* (sessionId: SessionId, workspaceId: WorkspaceId) {
      const model = yield* store.model;

      const shown = yield* agentBookAt(model, workspaceId, sessionId);

      const visibility = pairingVisibility(
        model.constellations,
        visibilitySession(model, sessionId)
      );

      // ADR 0146: no agent reads what a running Round has not published, its own checkout included.
      if (visibility.sides.length === 0) {
        const all = bookIn(model, workspaceId);

        return (
          (yield* heldProjection(store, model, workspaceId, sessionId, all, shown))?.book ?? shown
        );
      }

      const visible = yield* pairBook(
        store,
        visibility,
        shown,
        bookIn(model, workspaceId).sweeps,
        workspaceId,
        model.sequence
      );

      return visible.book;
    });

    const watch = (workspaceId: WorkspaceId, worktreeId?: WorktreeId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading, so nothing committed in between is missed.
          const live = yield* store.subscribe({ filter: about(workspaceId, worktreeId) });
          const model = yield* store.model;

          if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
          const selected = yield* worktreeOf(model, workspaceId, worktreeId);
          let checkout = checkoutOf(model, workspaceId, selected?.id);
          let shown = scopedBook(model, workspaceId, checkout, null);
          const first = VulnerabilityFeedItem.cases.Snapshot.make({ list: listOf(shown) });

          const updates = live.pipe(
            Stream.mapEffect(() =>
              Effect.map(store.model, (model): Result.Result<VulnerabilityFeedItem, void> => {
                const next = checkoutOf(model, workspaceId, selected?.id);
                const now = scopedBook(model, workspaceId, next, null);

                if (!sameCheckout(checkout, next)) {
                  checkout = next;
                  shown = now;

                  return Result.succeed(
                    VulnerabilityFeedItem.cases.Snapshot.make({ list: listOf(shown) })
                  );
                }

                const vulnerabilities: ReadonlyArray<Vulnerability> = changed(
                  shown.vulnerabilities,
                  now.vulnerabilities
                );

                const sweeps: ReadonlyArray<Sweep> = changed(shown.sweeps, now.sweeps);

                shown = now;

                return vulnerabilities.length + sweeps.length === 0
                  ? Result.failVoid
                  : Result.succeed(
                      VulnerabilityFeedItem.cases.Changed.make({ vulnerabilities, sweeps })
                    );
              })
            ),
            Stream.filterMap((change) => change)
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
      if (VulnerabilityCaller.$is("Lead")(request.caller)) return yield* leadOutsideCommit();
      const model = yield* store.model;
      const workspace = model.workspaces.get(request.workspaceId);

      if (workspace === undefined) return yield* missingWorkspace(request.workspaceId);
      const session = callerSession(request.caller);

      const selected =
        session === null
          ? yield* worktreeOf(model, request.workspaceId, request.worktreeId)
          : undefined;

      const checkout =
        session === null
          ? checkoutOf(model, request.workspaceId, selected?.id)
          : yield* sessionCheckout(model, request.workspaceId, session);

      const root =
        selected?.path ??
        (session === null ? undefined : model.sessions.get(session)?.session.cwd) ??
        workspace.path;

      const report = yield* loadImport({
        path: request.path,
        base: request.base ?? root,
        roots: request.roots,
        root,
      });

      const before = checkoutBook(bookIn(model, request.workspaceId), checkout);

      const after = yield* command({
        workspaceId: request.workspaceId,
        caller: request.caller,
        worktreeId: request.worktreeId,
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

    const books = Effect.fnUntraced(function* (workspaceId: WorkspaceId, cursor?: string) {
      const model = yield* store.model;

      if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
      const known = yield* loadKnownWorktrees(store, model, workspaceId);

      return yield* listBooks(model, workspaceId, known, undefined, cursor);
    });

    const selected = Effect.fnUntraced(function* (
      workspaceId: WorkspaceId,
      checkout: VulnerabilityCheckout
    ) {
      const model = yield* store.model;

      if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);

      return yield* selectBooks(model, workspaceId, checkout);
    });

    const watchSelected = (workspaceId: WorkspaceId, checkout: VulnerabilityCheckout) =>
      watchSelectedBooks(store, workspaceId, checkout);

    const seenIn = Effect.fnUntraced(function* (
      sessionId: SessionId,
      workspaceId: WorkspaceId,
      checkout: VulnerabilityCheckout
    ) {
      const model = yield* store.model;

      if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
      yield* sessionCheckout(model, workspaceId, sessionId);
      const access = crossBookAccess(model, sessionId);

      if (CrossBookAccess.$is("Confined")(access)) return yield* confinedCrossBook();

      const all = bookIn(model, workspaceId);

      const visibility = heldVisibility(
        model,
        workspaceId,
        all,
        access.held,
        access.heldContribution
      );

      const visibleAll =
        visibility.sides.length === 0
          ? all
          : (yield* pairBook(store, visibility, all, all.sweeps, workspaceId, model.sequence)).book;

      const picked = yield* selectBooks(model, workspaceId, checkout, visibleAll);
      const known = yield* loadKnownWorktrees(store, model, workspaceId);
      const listing = fullBookListing(model, workspaceId, known, visibleAll);

      return {
        ...picked,
        books: {
          ...listing,
          booksTotal: listing.books.length,
          loopsTotal: listing.loops.length,
          next: null,
        },
        sweepHomes: sweepHomesOf(model, workspaceId, visibleAll),
      };
    });

    return Vulnerabilities.of({
      books,
      selected,
      watchSelected,
      seenIn,
      command,
      importReport,
      agent,
      book,
      agentBook,
      seenBy,
      watch,
      linkFinding,
    });
  })
);
