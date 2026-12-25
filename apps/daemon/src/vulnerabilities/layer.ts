/** The Vulnerabilities implementation (`service.ts`), loaded when the service is first built. */
import {
  canonicalModel,
  checkoutOfBook,
  CommandId,
  DomainEvent,
  NotFound,
  RiskSummaryRef,
  type Sweep,
  type SessionId,
  type Vulnerability,
  type VulnerabilityBookKey,
  type VulnerabilityCheckout,
  VulnerabilityFeedItem,
  type VulnerabilityRefused,
  type WorkspaceId,
  type WorktreeId,
} from "@polaris/protocol";
import { Clock, Effect, Layer, Option, Result, Stream } from "effect";
import { enclosingLoop } from "../constellation/loop/model.ts";
import { withWorkerText } from "../constellation/statusPrivacy.ts";
import { CrossBookAccess, NO_PAIRED_SWEEPS, sameChain } from "../constellation/sweeps/index.ts";
import { CommitResult, EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import type { ReadModel } from "../store/model.ts";
import {
  emptyBook,
  isVulnerabilityEvent,
  type VulnerabilityBook,
  workspaceOf,
} from "../store/vulnerabilities.ts";
import {
  advanceAgentView,
  type AgentView,
  type AgentViewMode,
  createAgentViewCache,
  projectAgentView,
  scopedProjection,
} from "./agentView.ts";
import { loopBaseline } from "./baseline.ts";
import {
  fullBookListing,
  heldByAnotherLoop,
  listBooks,
  scopeOfBookKey,
  selectBooks,
  sweepHomesOf,
} from "./books.ts";
import { projectBookNames } from "./bookNames.ts";
import { isLeadCommand, VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import {
  checkHoldingBookBudgets,
  confinedCrossBook,
  resolveAgentHomeTarget,
  resolveUserHomeTarget,
  stampWrittenFrom,
} from "./crossBookCommand.ts";
import { decide, pairMergeRefused } from "./decider.ts";
import { earlierBooks } from "./earlierBooks.ts";
import {
  answerOf,
  asLead,
  confinedLeadDismiss,
  countedByAnotherLoop,
  leadDismissalOf,
  leadOutsideCommit,
  ownLabelRefusal,
} from "./leadDismissal.ts";
import { importOutcome, loadImport } from "./import/index.ts";
import { unchangedCode } from "./preExisting.ts";
import {
  checkoutBook,
  checkoutOf,
  type CheckoutScope,
  checkoutWorker,
  loopStamp,
  relatedSweeps,
  sameCheckout,
  sessionCheckout,
} from "./scope.ts";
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
    const viewCache = createAgentViewCache();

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

    const userTarget = (model: ReadModel, request: VulnerabilityRequest) =>
      Effect.gen(function* () {
        const { workspaceId } = request;

        if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
        const all = bookIn(model, workspaceId);

        if (request.book !== undefined) {
          const picked = yield* selectBooks(model, workspaceId, checkoutOfBook(request.book));

          return { checkout: scopeOfBookKey(request.book), all, scoped: picked.book };
        }

        if (request.home !== undefined) return yield* resolveUserHomeTarget(model, request, all);

        const checkout = checkoutOf(
          model,
          workspaceId,
          (yield* worktreeOf(model, workspaceId, request.worktreeId))?.id
        );

        return { checkout, all, scoped: checkoutBook(all, checkout) };
      });

    const resolveAgentTarget = (
      model: ReadModel,
      request: VulnerabilityRequest,
      sessionId: SessionId,
      storedAll: VulnerabilityBook,
      view: AgentView,
      bindLead: boolean
    ): Effect.Effect<
      {
        readonly checkout: CheckoutScope;
        readonly scopedStored: VulnerabilityBook;
        readonly scopedVisible: VulnerabilityBook;
        readonly writtenFrom: VulnerabilityBookKey | undefined;
        readonly recordHome: VulnerabilityBookKey | null;
        readonly related: ((sweep: Sweep) => boolean) | undefined;
        readonly lead:
          | { readonly caller: VulnerabilityCaller; readonly book: VulnerabilityBook }
          | undefined;
      },
      VulnerabilityRefused | NotFound
    > =>
      Effect.gen(function* () {
        const { workspaceId } = request;
        const importing = VulnerabilityCommand.$is("Import")(request.command);

        if (isLeadCommand(request.command)) {
          yield* sessionCheckout(model, workspaceId, sessionId);

          // V-405: a confined session's dismiss gets one fixed answer, before any Lead check.
          if (CrossBookAccess.$is("Confined")(view.access)) return yield* confinedLeadDismiss();

          // Bind Lead seats from visible Sweeps only, never unfiltered stored rows (ADR 0146).
          const lead = bindLead
            ? yield* asLead(model, workspaceId, request.caller, request.command, view.all)
            : undefined;

          return {
            checkout: {},
            scopedStored: storedAll,
            scopedVisible: view.all,
            writtenFrom: undefined,
            recordHome: null,
            related: undefined,
            lead,
          };
        }

        if (request.home !== undefined) {
          const home = yield* resolveAgentHomeTarget(model, request, sessionId, storedAll, view);

          return {
            ...home,
            related: relatedSweeps(model, workspaceId, sessionId, home.checkout),
            lead: undefined,
          };
        }

        const checkout = yield* sessionCheckout(model, workspaceId, sessionId);

        const related = importing
          ? undefined
          : relatedSweeps(model, workspaceId, sessionId, checkout);

        return {
          checkout,
          scopedStored: checkoutBook(storedAll, checkout, related),
          scopedVisible: checkoutBook(view.all, checkout, related),
          writtenFrom: undefined,
          recordHome: null,
          related,
          lead: undefined,
        };
      });

    const answerForAgent = (
      model: ReadModel,
      request: VulnerabilityRequest,
      postView: AgentView,
      resolved: {
        readonly checkout: CheckoutScope;
        readonly recordHome: VulnerabilityBookKey | null;
        readonly related: ((sweep: Sweep) => boolean) | undefined;
      }
    ) =>
      Effect.gen(function* () {
        if (isLeadCommand(request.command))
          return answerOf(request.caller, request.command, postView.all, emptyBook);

        if (resolved.recordHome !== null) {
          const picked = yield* selectBooks(
            model,
            request.workspaceId,
            checkoutOfBook(resolved.recordHome),
            postView.all
          );

          return picked.book;
        }

        return checkoutBook(postView.all, resolved.checkout, resolved.related);
      });

    const commitUserCommand = Effect.fnUntraced(function* (
      request: VulnerabilityRequest,
      at: string
    ) {
      const { workspaceId } = request;
      const importing = VulnerabilityCommand.$is("Import")(request.command);
      let beforeBook: VulnerabilityBook | undefined;

      const result = yield* store.commit<VulnerabilityRefused | NotFound>({
        commandId: request.commandId,
        decide: (model) =>
          Effect.gen(function* () {
            const { checkout, all, scoped } = yield* userTarget(model, request);

            beforeBook = scoped;

            const decided = yield* decide(
              {
                book: scoped,
                workspaceId,
                ...checkout,
                loopOrigin: null,
                numbers: {
                  sweep: all.sweeps.size + 1,
                  vulnerability: all.vulnerabilities.size + 1,
                },
                caller: request.caller,
                at,
                paired: NO_PAIRED_SWEEPS,
                sameChain: (a, b) => sameChain(model.sessions, a, b),
              },
              request.command
            );

            const budgetError = checkHoldingBookBudgets(
              model,
              workspaceId,
              all,
              scoped,
              checkout,
              decided,
              at,
              importing ? "E-IMPORT" : "E-TOO-LARGE",
              { crossBook: false, command: request.command, paired: false }
            );

            if (budgetError !== null) return yield* budgetError;

            return decided;
          }),
      });

      const current = yield* CommitResult.$match(result, {
        Committed: ({ model }) => Effect.succeed(model),
        Duplicate: () => store.model,
      });

      const after = (yield* userTarget(current, request)).scoped;

      return { before: beforeBook ?? after, after };
    });

    const commitAgentCommand = Effect.fnUntraced(function* (
      request: VulnerabilityRequest,
      sessionId: SessionId,
      at: string
    ) {
      const { workspaceId } = request;
      const snapshot = yield* store.model;
      const preExisting = yield* classification(snapshot, request, sessionId);
      const importing = VulnerabilityCommand.$is("Import")(request.command);

      const mode: AgentViewMode = isLeadCommand(request.command) ? "lead" : "agent";

      let committed:
        | {
            readonly preModel: ReadModel;
            readonly preView: AgentView;
            readonly checkout: CheckoutScope;
            readonly scopedVisible: VulnerabilityBook;
            readonly recordHome: VulnerabilityBookKey | null;
            readonly related: ((sweep: Sweep) => boolean) | undefined;
          }
        | undefined;

      const result = yield* store.commit<VulnerabilityRefused | NotFound>({
        commandId: request.commandId,
        decide: (model, _protect, staged) =>
          Effect.gen(function* () {
            if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
            const storedAll = bookIn(model, workspaceId);

            // Single choke point: every agent command is decided on one visible projection.
            const view = yield* projectAgentView(
              store,
              viewCache,
              model,
              workspaceId,
              sessionId,
              mode,
              staged
            );

            // V-411: a confined session's merge (an unfollowable Subagent chain too) gets one answer.
            if (
              VulnerabilityCommand.$is("Merge")(request.command) &&
              CrossBookAccess.$is("Confined")(view.access)
            )
              return yield* pairMergeRefused();

            const resolved = yield* resolveAgentTarget(
              model,
              request,
              sessionId,
              storedAll,
              view,
              true
            );

            const projection = scopedProjection(
              view,
              resolved.scopedStored,
              resolved.scopedVisible
            );

            const decided = yield* decide(
              {
                book: resolved.scopedStored,
                projection,
                workspaceId,
                ...resolved.checkout,
                loopOrigin:
                  view.paired.pairing === null &&
                  (VulnerabilityCommand.$is("StartSweep")(request.command) || importing)
                    ? yield* loopStamp(model, workspaceId, sessionId, resolved.checkout)
                    : null,
                numbers: {
                  sweep: storedAll.sweeps.size + 1,
                  vulnerability: storedAll.vulnerabilities.size + 1,
                },
                preExisting,
                caller: resolved.lead?.caller ?? request.caller,
                at,
                paired: view.paired,
                sameChain: (a, b) => sameChain(model.sessions, a, b),
              },
              request.command
            );

            // V-406: on the book the Loop counts; `storedGate` already refused any hidden credit.
            for (const dismissal of leadDismissalOf(decided))
              if (
                heldByAnotherLoop(
                  model,
                  workspaceId,
                  dismissal.constellationId,
                  dismissal.id,
                  storedAll
                )
              )
                return yield* countedByAnotherLoop(dismissal.id);

            const ownLabel = ownLabelRefusal(model, storedAll, decided);

            if (ownLabel !== null) return yield* ownLabel;

            const stamped = stampWrittenFrom(decided, resolved.writtenFrom);

            const budgetError = checkHoldingBookBudgets(
              model,
              workspaceId,
              storedAll,
              resolved.scopedStored,
              resolved.checkout,
              stamped,
              at,
              importing ? "E-IMPORT" : "E-TOO-LARGE",
              {
                crossBook: resolved.writtenFrom !== undefined,
                command: request.command,
                paired: view.active || view.paired.visibility.sides.length > 0,
                visibleAll: view.active ? view.all : undefined,
                visibleScoped: view.active ? resolved.scopedVisible : undefined,
              }
            );

            if (budgetError !== null) return yield* budgetError;

            committed = {
              preModel: model,
              preView: view,
              checkout: resolved.checkout,
              scopedVisible: resolved.scopedVisible,
              recordHome: resolved.recordHome,
              related: resolved.related,
            };

            return stamped;
          }),
      });

      return yield* CommitResult.$match(result, {
        Committed: ({ envelopes, model: current }) =>
          Effect.gen(function* () {
            const state = committed!;

            const postView = advanceAgentView(
              viewCache,
              state.preModel,
              state.preView,
              current,
              envelopes,
              workspaceId
            );

            const after = yield* answerForAgent(current, request, postView, state);

            return { before: state.scopedVisible, after };
          }),
        Duplicate: () =>
          Effect.gen(function* () {
            const current = yield* store.model;

            if (!current.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
            const storedAll = bookIn(current, workspaceId);

            const postView = yield* projectAgentView(
              store,
              viewCache,
              current,
              workspaceId,
              sessionId,
              mode
            );

            const resolved = yield* resolveAgentTarget(
              current,
              request,
              sessionId,
              storedAll,
              postView,
              false
            );

            const after = yield* answerForAgent(current, request, postView, resolved);

            return { before: after, after };
          }),
      });
    });

    const commitCommand = Effect.fnUntraced(function* (request: VulnerabilityRequest) {
      // ADR 0146: a Lead caller exists only inside the commit (`asLead`), never as a request's.
      if (VulnerabilityCaller.$is("Lead")(request.caller)) return yield* leadOutsideCommit();
      const sessionId = callerSession(request.caller);
      const at = new Date(yield* Clock.currentTimeMillis).toISOString();

      return sessionId === null
        ? yield* commitUserCommand(request, at)
        : yield* commitAgentCommand(request, sessionId, at);
    });

    const command = (request: VulnerabilityRequest) =>
      Effect.map(commitCommand(request), ({ after }) => after);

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

    const ownBook = Effect.fnUntraced(function* (sessionId: SessionId, workspaceId: WorkspaceId) {
      const model = yield* store.model;

      if (!model.workspaces.has(workspaceId)) return yield* missingWorkspace(workspaceId);
      const checkout = yield* sessionCheckout(model, workspaceId, sessionId);

      const view = yield* projectAgentView(
        store,
        viewCache,
        model,
        workspaceId,
        sessionId,
        "agent"
      );

      const related = relatedSweeps(model, workspaceId, sessionId, checkout);

      return { all: view.all, checkout, shown: checkoutBook(view.all, checkout, related) };
    });

    const seenBy = (sessionId: SessionId, workspaceId: WorkspaceId) =>
      Effect.map(ownBook(sessionId, workspaceId), ({ shown }) => shown);

    const earlierHere = (sessionId: SessionId, workspaceId: WorkspaceId) =>
      Effect.map(ownBook(sessionId, workspaceId), ({ all, checkout, shown }) =>
        earlierBooks(all, shown, checkout)
      );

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

      if (session !== null) yield* sessionCheckout(model, request.workspaceId, session);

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

      const { before, after } = yield* commitCommand({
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

      const view = yield* projectAgentView(
        store,
        viewCache,
        model,
        workspaceId,
        sessionId,
        "agent"
      );

      if (CrossBookAccess.$is("Confined")(view.access)) return yield* confinedCrossBook();

      const picked = yield* selectBooks(model, workspaceId, checkout, view.all);
      const known = yield* loadKnownWorktrees(store, model, workspaceId);

      // Names are incidental to the read, so a fenced one is left out rather than fencing the reader.
      const listing = yield* withWorkerText(
        store,
        { kind: "session", sessionId },
        (allow) =>
          Effect.succeed(
            projectBookNames(model, fullBookListing(model, workspaceId, known, view.all), allow)
          ),
        "implicit"
      );

      return {
        ...picked,
        books: {
          ...listing,
          booksTotal: listing.books.length,
          loopsTotal: listing.loops.length,
          next: null,
        },
        sweepHomes: sweepHomesOf(model, workspaceId, view.all),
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
      earlierHere,
      watch,
      linkFinding,
    });
  })
);
