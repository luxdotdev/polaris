// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- RPC/IPC boundaries accept untrusted bytes; matching schemas decode both directions before use.
import * as P from "@polaris/protocol";
import { languageEventContext, languageProposalResources } from "./events.ts";
import { Option, Predicate, Schema } from "effect";

export const languageMethods = {
  "languages.catalog": P.GetLanguageCatalog,
  "languages.sql.dialect.get": P.GetSqlDialect,
  "languages.sql.dialect.select": P.SelectSqlDialect,
  "languages.python.interpreters": P.ListPythonInterpreters,
  "languages.python.select": P.SelectPythonInterpreter,
  "languages.host.state": P.GetLanguageHostState,
  "languages.host.processBudget.get": P.GetLanguageProcessBudget,
  "languages.host.processBudget.set": P.SetLanguageProcessBudget,
  "languages.availability": P.GetLanguageAvailability,
  "languages.install": P.InstallLanguageTool,
  "languages.install.cancel": P.CancelLanguageInstall,
  "languages.discover": P.DiscoverLanguageProject,
  "languages.trust.get": P.GetLanguageTrust,
  "languages.trust.set": P.SetLanguageTrust,
  "languages.trust.inspect": P.InspectLanguageTrust,
  "languages.trust.change": P.ChangeLanguageTrust,
  "languages.server.restart": P.RestartLanguageServer,
  "languages.workspace.restart": P.RestartWorkspaceLanguages,

  "languages.context.acquire": P.AcquireLanguageContext,
  "languages.context.release": P.ReleaseLanguageContext,
  "languages.context.restart": P.RestartLanguageContext,
  "languages.document.sync": P.SyncLanguageDocument,
  "languages.document.acknowledge": P.AcknowledgeLanguageDocument,
  "languages.edit.prepare": P.PrepareLanguageEdit,
  "languages.request": P.RequestLanguageFeature,
  "languages.cancel": P.CancelLanguageRequest,
  "languages.progress.cancel": P.CancelLanguageProgress,
  "languages.server.respond": P.RespondLanguageServer,
  "languages.context.configure": P.ConfigureLanguageContext,
  "languages.format": P.PreflightLanguageFormat,
  "languages.format.project": P.RunLanguageProjectFormat,
  "languages.edit.decide": P.AcceptLanguageEdit,
  "languages.operation.get": P.GetLanguageOperation,
  "languages.operation.recover": P.RecoverLanguageOperation,
  "languages.tree.edit.decide": P.DecideLanguageTreeEdit,
  "languages.tree.operation.get": P.GetLanguageTreeOperation,
  "languages.tree.operation.recover": P.RecoverLanguageTreeOperation,
  "languages.preview.media": P.ReadLanguagePreviewMedia,
} as const;

export const languageFeeds = {
  "languages.host.state.watch": {
    input: P.WatchLanguageHostState.payloadSchema,
    item: P.LanguageHostState,
  },
  "languages.log.watch": {
    input: P.WatchLanguageServerLog.payloadSchema,
    item: P.LanguageServerLogEvent,
  },
  "languages.context.watch": {
    input: P.WatchLanguageContext.payloadSchema,
    item: P.LanguageContextEvent,
  },
  "languages.install.watch": {
    input: P.WatchLanguageInstall.payloadSchema,
    item: P.LanguageInstallProgress,
  },
  "languages.availability.watch": {
    input: P.WatchLanguageAvailability.payloadSchema,
    item: Schema.Array(P.LanguageAvailability).check(Schema.isMaxLength(512)),
  },
} as const;

export type LanguageMethod = keyof typeof languageMethods;

export type LanguageInput<M extends LanguageMethod> =
  (typeof languageMethods)[M]["payloadSchema"]["Type"];

export type LanguageOutput<M extends LanguageMethod> =
  (typeof languageMethods)[M]["successSchema"]["Type"];

export type LanguageFeed = keyof typeof languageFeeds;

export type LanguageFeedInput<K extends LanguageFeed> = (typeof languageFeeds)[K]["input"]["Type"];

export type LanguageFeedItem<K extends LanguageFeed> = (typeof languageFeeds)[K]["item"]["Type"];

interface ContextOperation {
  readonly contextId: string;
  readonly providerId: string;
  readonly checkout: P.LanguageCheckout;
  readonly previous: P.LanguageContextIdentity | undefined;
  readonly token: symbol | null;
}

/** Supplied by the authenticated existing Host connection; never opens another transport. */
export interface LanguageTransport {
  readonly hostId: P.HostId;
  readonly clientId: string;
  readonly capabilities: ReadonlyArray<P.Capability>;
  readonly signal: AbortSignal;
  readonly invoke: (
    method: LanguageMethod,
    input: unknown,
    signal: AbortSignal
  ) => Promise<unknown>;
  readonly watch: (
    kind: LanguageFeed,
    input: unknown,
    signal: AbortSignal
  ) => AsyncIterable<unknown>;
  readonly takeBlob: (id: P.BlobId, maxBytes: number, signal: AbortSignal) => Promise<Uint8Array>;
}

export const languageFailure = (reason: P.LanguageError["reason"]) =>
  new P.LanguageError({
    reason,
    message: `Language operation: ${reason}`,
    retryable: reason === "not-connected",
  });

/** Parse errors never include private Settings or unsaved document values. */
export const decodeLanguage = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown
): S["Type"] => {
  try {
    return Schema.decodeUnknownSync(schema)(value);
  } catch {
    throw languageFailure("invalid-input");
  }
};

const authorize = (transport: LanguageTransport, value: unknown) => {
  const identity = Schema.decodeUnknownOption(
    Schema.Struct({
      clientId: Schema.optionalKey(Schema.String),
      context: Schema.optionalKey(P.LanguageContextIdentity),
      fence: Schema.optionalKey(P.LanguageRequestFence),
      acceptance: Schema.optionalKey(P.LanguageTreeEditAcceptance),
    })
  )(value);

  if (Option.isNone(identity)) throw languageFailure("invalid-input");
  const input = identity.value;
  const context = input.context ?? input.fence?.context ?? input.acceptance?.fence.context;

  if (
    (input.clientId !== undefined && input.clientId !== transport.clientId) ||
    (context !== undefined &&
      (context.clientId !== transport.clientId || context.hostId !== transport.hostId))
  )
    throw languageFailure("not-owner");
};

export class LanguageAccess {
  private pendingCalls = 0;
  private readonly acks = new Map<string, P.LanguageSyncAck>();
  private readonly contexts = new Map<string, P.LanguageContextIdentity>();
  private readonly contextOperations = new Map<string, symbol>();
  private readonly lifetime = new AbortController();
  /** Per context: the caller's interest to the per-acquire interest sent to the Host. */
  private readonly interests = new Map<string, Map<string, string>>();
  private readonly nonce = crypto.randomUUID().slice(0, 8);
  private acquisitions = 0;
  private readonly lost = () => this.dispose();

  constructor(readonly transport: LanguageTransport) {
    transport.signal.addEventListener("abort", this.lost, { once: true });
  }

  dispose() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.transport.signal.removeEventListener("abort", this.lost);

    if (!this.transport.signal.aborted) {
      const signal = AbortSignal.any([this.transport.signal, AbortSignal.timeout(1000)]);

      for (const [id, interests] of this.interests) {
        const context = this.contexts.get(id);

        if (context === undefined) continue;

        for (const interestId of interests.values())
          void Promise.resolve()
            .then(() =>
              this.transport.invoke("languages.context.release", { context, interestId }, signal)
            )
            .catch(() => undefined);
      }
    }

    this.acks.clear();
    this.contexts.clear();
    this.contextOperations.clear();
    this.interests.clear();
  }

  private owner(input: unknown) {
    authorize(this.transport, input);

    const value = decodeLanguage(
      Schema.Struct({
        context: Schema.optionalKey(P.LanguageContextIdentity),
        fence: Schema.optionalKey(P.LanguageRequestFence),
        acceptance: Schema.optionalKey(P.LanguageTreeEditAcceptance),
      }),
      input
    );

    const fence = value.fence ?? value.acceptance?.fence;
    const context = value.context ?? fence?.context;

    if (
      context !== undefined &&
      JSON.stringify(this.contexts.get(context.contextId)) !== JSON.stringify(context)
    )
      throw languageFailure("not-owner");

    if (fence !== undefined) {
      const ack = this.acks.get(fence.context.contextId);

      if (ack === undefined || !P.languageFenceSatisfied(fence, ack))
        throw languageFailure("stale-document");
    }
  }

  private hostFacts(value: unknown) {
    const host = Schema.decodeUnknownOption(Schema.Struct({ hostId: P.HostId }))(value);

    if (Option.isSome(host) && host.value.hostId !== this.transport.hostId)
      throw languageFailure("not-owner");

    const hosts = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ hostId: P.HostId })))(
      value
    );

    if (Option.isSome(hosts) && hosts.value.some((entry) => entry.hostId !== this.transport.hostId))
      throw languageFailure("not-owner");
  }

  private beginContextOperation(method: LanguageMethod, input: unknown): ContextOperation | null {
    if (
      ![
        "languages.context.acquire",
        "languages.context.restart",
        "languages.context.configure",
      ].includes(method)
    )
      return null;

    const requested =
      method === "languages.context.acquire"
        ? decodeLanguage(P.AcquireLanguageContext.payloadSchema, input)
        : decodeLanguage(P.RestartLanguageContext.payloadSchema, input).context;

    const token = method === "languages.context.acquire" ? null : Symbol();

    if (token !== null) this.contextOperations.set(requested.contextId, token);

    return { ...requested, previous: this.contexts.get(requested.contextId), token };
  }

  private currentContextOperation(operation: ContextOperation, context: P.LanguageContextIdentity) {
    const current = JSON.stringify(this.contexts.get(operation.contextId));
    const previous = JSON.stringify(operation.previous);

    if (operation.token !== null) {
      if (
        this.contextOperations.get(operation.contextId) !== operation.token ||
        (current !== previous && current !== JSON.stringify(context))
      )
        throw languageFailure("stale-generation");
    } else if (
      this.contextOperations.has(operation.contextId) ||
      (current !== previous && current !== JSON.stringify(context))
    )
      throw languageFailure("stale-generation");
  }

  private validateContextOperation(
    method: LanguageMethod,
    operation: ContextOperation,
    context: P.LanguageContextIdentity
  ) {
    if (
      operation.contextId !== context.contextId ||
      operation.providerId !== context.providerId ||
      JSON.stringify(operation.checkout) !== JSON.stringify(context.checkout)
    )
      throw languageFailure("not-owner");

    this.currentContextOperation(operation, context);
    const previous = operation.previous;

    if (previous === undefined) return;

    if (
      context.generation < previous.generation ||
      (context.generation === previous.generation &&
        (method === "languages.context.restart" ||
          JSON.stringify(context) !== JSON.stringify(previous)))
    )
      throw languageFailure("stale-generation");
  }

  private track(
    method: LanguageMethod,
    input: unknown,
    wire: unknown,
    output: unknown,
    operation: ContextOperation | null
  ) {
    this.hostFacts(output);

    if (method === "languages.server.restart" || method === "languages.workspace.restart") {
      this.trackRestarts(method, input, output);
    }

    if (operation !== null) {
      const snapshot = decodeLanguage(P.LanguageContextSnapshot, output);
      authorize(this.transport, { context: snapshot.context });
      this.validateContextOperation(method, operation, snapshot.context);

      if (
        !P.languageFenceSatisfied(
          { context: snapshot.context, requiredSequence: 0, documents: [] },
          snapshot.ack
        )
      )
        throw languageFailure("stale-generation");
      this.contexts.set(snapshot.context.contextId, snapshot.context);
      this.acks.set(snapshot.context.contextId, snapshot.ack);

      if (method === "languages.context.acquire") this.held(input, wire, snapshot.context);
    }
  }

  /** Records a new acquire's own interest and releases the one it supersedes for the same caller. */
  private held(input: unknown, wire: unknown, context: P.LanguageContextIdentity) {
    const { contextId, interestId } = decodeLanguage(P.AcquireLanguageContext.payloadSchema, input);
    const own = decodeLanguage(P.AcquireLanguageContext.payloadSchema, wire).interestId;
    const interests = this.interests.get(contextId) ?? new Map<string, string>();
    const previous = interests.get(interestId);
    interests.set(interestId, own);
    this.interests.set(contextId, interests);

    if (previous !== undefined && previous !== own) this.releaseOwn(context, previous);
  }

  private releaseOwn(context: P.LanguageContextIdentity, interestId: string) {
    const signal = AbortSignal.any([this.transport.signal, AbortSignal.timeout(1000)]);
    void Promise.resolve()
      .then(() =>
        this.transport.invoke("languages.context.release", { context, interestId }, signal)
      )
      .catch(() => undefined);
  }

  /** Acquires get a unique interest so a late release only ever drops the acquire it came from. */
  private wireInput(method: LanguageMethod, input: unknown) {
    if (method === "languages.context.acquire") {
      const acquire = decodeLanguage(P.AcquireLanguageContext.payloadSchema, input);
      const suffix = `.${this.nonce}-${++this.acquisitions}`;
      const interestId = `${acquire.interestId.slice(0, 128 - suffix.length)}${suffix}`;

      return { ...acquire, interestId };
    }

    if (method === "languages.context.release") {
      const release = decodeLanguage(P.ReleaseLanguageContext.payloadSchema, input);
      const own = this.interests.get(release.context.contextId)?.get(release.interestId);

      return own === undefined ? release : { ...release, interestId: own };
    }

    return input;
  }

  private trackRestarts(
    method: "languages.server.restart" | "languages.workspace.restart",
    input: unknown,
    output: unknown
  ) {
    const snapshots = decodeLanguage(Schema.Array(P.LanguageContextSnapshot), output);

    const scope =
      method === "languages.server.restart"
        ? decodeLanguage(P.RestartLanguageServer.payloadSchema, input)
        : decodeLanguage(P.RestartWorkspaceLanguages.payloadSchema, input);

    for (const snapshot of snapshots) {
      const context = snapshot.context;
      const previous = this.contexts.get(context.contextId);
      authorize(this.transport, { context });

      if (
        previous === undefined ||
        previous.providerId !== context.providerId ||
        JSON.stringify(previous.checkout) !== JSON.stringify(context.checkout) ||
        ("checkout" in scope
          ? JSON.stringify(scope.checkout) !== JSON.stringify(context.checkout) ||
            scope.providerId !== context.providerId
          : scope.workspaceId !== context.checkout.workspaceId)
      )
        throw languageFailure("not-owner");

      if (
        context.generation < previous.generation ||
        (context.generation === previous.generation &&
          JSON.stringify(context) !== JSON.stringify(previous)) ||
        !P.languageFenceSatisfied({ context, requiredSequence: 0, documents: [] }, snapshot.ack)
      )
        throw languageFailure("stale-generation");
    }

    for (const snapshot of snapshots) {
      this.contexts.set(snapshot.context.contextId, snapshot.context);
      this.acks.set(snapshot.context.contextId, snapshot.ack);
    }
  }

  private async installEligible(
    method: LanguageMethod,
    input: LanguageInput<LanguageMethod>,
    signal: AbortSignal
  ) {
    if (method !== "languages.install") return;
    const install = decodeLanguage(P.InstallLanguageTool.payloadSchema, input);
    const catalog = await this.request("languages.catalog", {}, signal);
    const tool = catalog.tools.find((entry) => entry.id === install.toolId);

    if (tool === undefined || !P.languageToolOffered(tool)) throw languageFailure("not-offered");
  }

  private proposals(proposals: ReadonlyArray<P.LanguageEditProposal>) {
    if (
      proposals.some(languageProposalResources) &&
      !this.transport.capabilities.includes("languages.resources")
    )
      throw languageFailure("unsupported-capability");
  }

  private feed(
    kind: LanguageFeed,
    input: LanguageFeedInput<LanguageFeed>,
    output: LanguageFeedItem<LanguageFeed>
  ) {
    if (kind === "languages.host.state.watch") {
      const state = decodeLanguage(P.LanguageHostState, output);

      if (state.hostId !== this.transport.hostId) throw languageFailure("not-owner");

      return;
    }

    if (kind === "languages.log.watch") {
      const expected = decodeLanguage(P.WatchLanguageServerLog.payloadSchema, input).context;
      const event = decodeLanguage(P.LanguageServerLogEvent, output);

      if (JSON.stringify(event.context) !== JSON.stringify(expected))
        throw languageFailure("not-owner");

      return;
    }

    if (kind !== "languages.context.watch") return;
    const expected = decodeLanguage(P.WatchLanguageContext.payloadSchema, input).context;
    const event = decodeLanguage(P.LanguageContextEvent, output);

    if (JSON.stringify(languageEventContext(event)) !== JSON.stringify(expected))
      throw languageFailure("not-owner");

    if (Predicate.isTagged(event, "Replaced")) {
      const previous = this.contexts.get(expected.contextId);
      const replacement = event.replacement;
      authorize(this.transport, { context: replacement });

      if (
        replacement.contextId !== expected.contextId ||
        replacement.providerId !== expected.providerId ||
        JSON.stringify(replacement.checkout) !== JSON.stringify(expected.checkout) ||
        replacement.generation <= expected.generation ||
        JSON.stringify(event.ack.context) !== JSON.stringify(replacement)
      )
        throw languageFailure("not-owner");

      if (JSON.stringify(previous) === JSON.stringify(expected)) {
        this.contexts.set(replacement.contextId, replacement);
        this.acks.set(replacement.contextId, event.ack);
      }
    }

    if (
      Predicate.isTagged(event, "ServerRequest") &&
      Predicate.isTagged(event.payload, "ApplyEdit")
    )
      this.proposals([event.payload.proposal]);
  }

  private completed(
    method: LanguageMethod,
    input: LanguageInput<LanguageMethod>,
    output: LanguageOutput<LanguageMethod>
  ) {
    if (method === "languages.tree.edit.decide") this.owner(input);

    if (method === "languages.request")
      this.proposals(decodeLanguage(P.LanguageFeatureResult, output).proposals ?? []);

    if (method === "languages.document.sync") {
      const sync = decodeLanguage(P.SyncLanguageDocument.payloadSchema, input);
      const ack = decodeLanguage(P.LanguageSyncAck, output);

      const documents = Predicate.isTagged(sync.notification, "Close")
        ? []
        : [{ uri: sync.notification.uri, version: sync.notification.version }];

      if (
        ack.acceptedSequence !== sync.sequence ||
        !P.languageFenceSatisfied(
          { context: sync.context, requiredSequence: sync.sequence, documents },
          ack
        )
      )
        throw languageFailure("stale-document");
      this.acks.set(sync.context.contextId, ack);
    }

    if (method === "languages.request" || method === "languages.format") {
      this.owner(input);

      const original = decodeLanguage(
        Schema.Struct({ requestId: P.LanguageKey, fence: P.LanguageRequestFence }),
        input
      );

      const fenced = Schema.decodeUnknownOption(
        Schema.Struct({ requestId: P.LanguageKey, fence: P.LanguageRequestFence })
      )(output);

      if (
        Option.isSome(fenced) &&
        (fenced.value.requestId !== original.requestId ||
          JSON.stringify(fenced.value.fence) !== JSON.stringify(original.fence))
      )
        throw languageFailure("stale-document");
    }
  }

  private released(method: LanguageMethod, input: unknown, wire: unknown) {
    if (method !== "languages.context.release") return;
    const release = decodeLanguage(P.ReleaseLanguageContext.payloadSchema, input);
    const sent = decodeLanguage(P.ReleaseLanguageContext.payloadSchema, wire).interestId;
    const interests = this.interests.get(release.context.contextId);

    // A newer acquire of the same caller interest replaced what this release dropped.
    if (interests?.get(release.interestId) !== sent) return;
    interests.delete(release.interestId);

    if (interests?.size === 0) {
      this.interests.delete(release.context.contextId);
      this.contexts.delete(release.context.contextId);
      this.acks.delete(release.context.contextId);
      this.contextOperations.delete(release.context.contextId);
    }
  }

  private guard(method: keyof typeof P.LANGUAGE_RPC_CAPABILITIES) {
    if (this.transport.signal.aborted || this.lifetime.signal.aborted)
      throw languageFailure("not-connected");

    if (!P.languageRpcAllowed(method, this.transport.capabilities))
      throw languageFailure("unsupported-capability");
  }

  async request<M extends LanguageMethod>(
    method: M,
    value: LanguageInput<M>,
    signal = new AbortController().signal
  ): Promise<LanguageOutput<M>> {
    this.guard(method);
    const input = decodeLanguage(languageMethods[method].payloadSchema, value);
    this.owner(input);

    if (method === "languages.context.acquire" && this.contexts.size >= 1024)
      throw languageFailure("queue-full");
    const timeout = AbortSignal.timeout(30000);
    const joined = AbortSignal.any([this.transport.signal, this.lifetime.signal, signal, timeout]);

    if (joined.aborted) throw languageFailure("cancelled");

    if (this.pendingCalls >= 128) throw languageFailure("queue-full");
    const wire = this.wireInput(method, input);
    this.pendingCalls++;
    const operation = this.beginContextOperation(method, input);

    let invoked: Promise<unknown> | null = null;

    try {
      await this.installEligible(method, input, joined);

      // An acquire runs to its outcome even after the caller gives up, so its interest can be released.
      const transportSignal =
        method === "languages.context.acquire"
          ? AbortSignal.any([this.transport.signal, timeout])
          : joined;

      invoked = this.transport.invoke(method, wire, transportSignal);
      const result = await abortable(invoked, joined);
      this.guard(method);
      // SAFETY: the method indexes its corresponding validated success schema.
      const decoded = decodeLanguage(languageMethods[method].successSchema, result);
      this.track(method, input, wire, decoded, operation);

      this.completed(method, input, decoded);
      this.released(method, input, wire);

      return decoded;
    } catch (error) {
      if (method === "languages.context.acquire") this.releaseLate(invoked, wire);

      throw this.failure(error, timeout, joined);
    } finally {
      this.pendingCalls--;

      if (operation !== null && this.contextOperations.get(operation.contextId) === operation.token)
        this.contextOperations.delete(operation.contextId);
    }
  }

  private failure(error: unknown, timeout: AbortSignal, joined: AbortSignal) {
    if (this.transport.signal.aborted || this.lifetime.signal.aborted)
      return languageFailure("not-connected");

    if (timeout.aborted) return languageFailure("timeout");

    if (joined.aborted) return languageFailure("cancelled");

    return Schema.is(P.LanguageError)(error) ? error : languageFailure("server-failed");
  }

  /** A failed or cancelled acquire may still succeed on the Host; release its own interest. */
  private releaseLate(invoked: Promise<unknown> | null, wire: unknown) {
    if (invoked === null) return;
    const { contextId, interestId } = decodeLanguage(P.AcquireLanguageContext.payloadSchema, wire);
    void invoked
      .then((result) => {
        if (this.transport.signal.aborted) return;

        if ([...(this.interests.get(contextId)?.values() ?? [])].includes(interestId)) return;
        const { context } = decodeLanguage(P.AcquireLanguageContext.successSchema, result);
        this.releaseOwn(context, interestId);
      })
      .catch(() => undefined);
  }

  async *watch<K extends LanguageFeed>(
    kind: K,
    value: LanguageFeedInput<K>,
    signal: AbortSignal
  ): AsyncIterable<LanguageFeedItem<K>> {
    this.guard(kind);
    const input = decodeLanguage(languageFeeds[kind].input, value);
    this.owner(input);
    const joined = AbortSignal.any([this.transport.signal, this.lifetime.signal, signal]);

    let iterator: AsyncIterator<unknown> | undefined;

    try {
      iterator = this.transport.watch(kind, input, joined)[Symbol.asyncIterator]();

      while (!joined.aborted) {
        const next = await abortable(iterator.next(), joined);

        if (next.done) return;
        this.guard(kind);
        // SAFETY: the feed indexes its matching decoded item schema.
        const decoded = decodeLanguage(languageFeeds[kind].item, next.value);
        this.hostFacts(decoded);
        this.feed(kind, input, decoded);
        yield decoded;
      }
    } catch {
      if (this.transport.signal.aborted || this.lifetime.signal.aborted)
        throw languageFailure("not-connected");
      throw languageFailure(joined.aborted ? "cancelled" : "server-failed");
    } finally {
      void Promise.resolve()
        .then(() => iterator?.return?.())
        .catch(() => undefined);
    }
  }
}

export const abortable = <A>(promise: Promise<A>, signal: AbortSignal): Promise<A> =>
  new Promise((resolve, reject) => {
    const aborted = () => reject(languageFailure("cancelled"));

    if (signal.aborted) {
      aborted();
    } else signal.addEventListener("abort", aborted, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", aborted);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", aborted);
        reject(error);
      }
    );
  });

export * from "./documents.ts";
