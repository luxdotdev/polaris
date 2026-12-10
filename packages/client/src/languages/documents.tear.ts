import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import * as P from "@polaris/protocol";
import { Predicate } from "effect";
import { LanguageDocuments, type LanguageOpenSnapshot } from "./documents.ts";
import {
  decodeLanguage,
  LanguageAccess,
  languageFailure,
  type LanguageTransport,
} from "./index.ts";

const hostId = P.HostId.make("lsp-host");

const checkout = P.LanguageCheckout.cases.Workspace.make({
  workspaceId: P.WorkspaceId.make("lsp-workspace"),
  path: "/fixture",
});

const settings = P.LanguageEffectiveSettings.make({
  revision: 0,
  formatOnSave: true,
  formatter: P.LanguageFormatterSelection.cases.None.make({}),
  providers: [],
  settings: {},
  origins: {},
});

const LIMITS = P.LanguageLimits.make({
  messageBytes: 1048576,
  queuedMessages: 256,
  outstandingRequests: 128,
  documents: 1024,
  diagnosticsPerDocument: 2000,
  logBytes: 65536,
  requestTimeoutMs: 30000,
});

const DOC_URI = "file:///fixture/a.ts";

const ACQUIRE_INPUT = {
  clientId: "client",
  contextId: "context",
  checkout,
  path: "/fixture/a.ts",
  providerId: "typescript",
  settings,
  interestId: "editor",
};

type Act =
  | { readonly op: "reconnect" }
  | { readonly op: "finish-acquire" }
  | { readonly op: "disconnect" }
  | { readonly op: "sync"; readonly failAfterApply: boolean }
  | { readonly op: "request" };

interface HostContextState {
  readonly context: P.LanguageContextIdentity;
  acceptedSequence: number;
  readonly versions: Map<string, number>;
}

interface Snap {
  readonly connected: boolean;
  readonly pendingAcquires: number;
  readonly liveHostContexts: number;
  readonly hostAcceptedSequence: number | null;
  readonly clientSequence: number;
  readonly staleSyncFailures: number;
  readonly hadOverlappingAcquire: boolean;
  readonly hadFailAfterApply: boolean;
}

type ContextSnapshot = (typeof P.LanguageContextSnapshot)["Type"];

interface DeferredAcquire {
  readonly context: P.LanguageContextIdentity;
  readonly resolve: (snapshot: ContextSnapshot) => void;
}

class FakeLanguageHost {
  nextGeneration = 0;
  readonly liveContexts = new Map<number, HostContextState>();
  readonly pendingAcquires: Array<DeferredAcquire> = [];
  readonly syncFailByVersion = new Map<number, boolean>();
  staleSyncFailures = 0;

  makeAccess(): LanguageAccess {
    const controller = new AbortController();

    const invoke: LanguageTransport["invoke"] = async (method, input) => {
      if (method === "languages.context.acquire") {
        const generation = ++this.nextGeneration;

        const context = P.LanguageContextIdentity.make({
          hostId,
          clientId: "client",
          contextId: "context",
          checkout,
          projectRoot: "/fixture",
          providerId: "typescript",
          configurationFingerprint: "a".repeat(64),
          generation,
        });

        this.liveContexts.set(generation, { context, acceptedSequence: 0, versions: new Map() });

        const deferred = Promise.withResolvers<ContextSnapshot>();
        this.pendingAcquires.push({ context, resolve: deferred.resolve });

        return deferred.promise;
      }

      if (method === "languages.context.release") {
        const req = decodeLanguage(P.ReleaseLanguageContext.payloadSchema, input);
        this.liveContexts.delete(req.context.generation);

        return undefined;
      }

      if (method === "languages.document.sync") {
        const req = decodeLanguage(P.SyncLanguageDocument.payloadSchema, input);
        const state = this.liveContexts.get(req.context.generation);

        if (state === undefined) throw languageFailure("not-owner");

        if (req.sequence !== state.acceptedSequence + 1) throw languageFailure("stale-document");

        state.acceptedSequence = req.sequence;

        if (Predicate.isTagged(req.notification, "Close"))
          state.versions.delete(req.notification.uri);
        else state.versions.set(req.notification.uri, req.notification.version);

        const failNow = Predicate.isTagged(req.notification, "Change")
          ? (this.syncFailByVersion.get(req.notification.version) ?? false)
          : false;

        if (failNow) throw new Error("transport failed after host applied sync");

        const documents = [...state.versions.entries()].map(([uri, version]) => ({ uri, version }));

        return P.LanguageSyncAck.make({
          context: state.context,
          acceptedSequence: state.acceptedSequence,
          documents,
        });
      }

      if (method === "languages.request") {
        const req = decodeLanguage(P.RequestLanguageFeature.payloadSchema, input);

        return P.LanguageFeatureResult.make({
          requestId: req.requestId,
          fence: req.fence,
          result: null,
        });
      }

      throw languageFailure("server-failed");
    };

    return new LanguageAccess({
      hostId,
      clientId: "client",
      capabilities: ["languages"],
      signal: controller.signal,
      invoke,
      watch: async function* () {},
      takeBlob: async () => new Uint8Array(),
    });
  }

  completeNextAcquire(): boolean {
    const next = this.pendingAcquires.shift();

    if (next === undefined) return false;

    const ack = P.LanguageSyncAck.make({
      context: next.context,
      acceptedSequence: 0,
      documents: [],
    });

    next.resolve(
      P.LanguageContextSnapshot.make({
        context: next.context,
        ack,
        limits: LIMITS,
        runtime: P.LanguageRuntime.cases.Starting.make({}),
      })
    );

    return true;
  }

  latestContext(): HostContextState | null {
    let best: HostContextState | null = null;

    for (const ctx of this.liveContexts.values())
      if (best === null || ctx.context.generation > best.context.generation) best = ctx;

    return best;
  }
}

interface DocsHarness {
  readonly fakeHost: FakeLanguageHost;
  readonly docs: LanguageDocuments;
  docVersion: number;
  connected: boolean;
  clientSequence: number;
  requestSeq: number;
  reconnectsInFlight: number;
  hadOverlappingAcquire: boolean;
  hadFailAfterApply: boolean;
}

const createHarness = (): DocsHarness => {
  const fakeHost = new FakeLanguageHost();
  let docVersion = 1;

  const snapshots = (): ReadonlyArray<LanguageOpenSnapshot> => [
    P.LanguageDocumentNotification.cases.Open.make({
      uri: DOC_URI,
      languageId: "typescript",
      version: docVersion,
      text: `const v = ${docVersion};`,
    }),
  ];

  const docs = new LanguageDocuments(ACQUIRE_INPUT, snapshots);

  return {
    fakeHost,
    docs,
    get docVersion() {
      return docVersion;
    },
    set docVersion(v: number) {
      docVersion = v;
    },
    connected: false,
    clientSequence: 0,
    requestSeq: 0,
    reconnectsInFlight: 0,
    hadOverlappingAcquire: false,
    hadFailAfterApply: false,
  };
};

const flushMicrotasks = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const snapshotOf = (h: DocsHarness): Snap => {
  const latest = h.fakeHost.latestContext();

  return {
    connected: h.connected,
    pendingAcquires: h.fakeHost.pendingAcquires.length,
    liveHostContexts: h.fakeHost.liveContexts.size,
    hostAcceptedSequence: latest?.acceptedSequence ?? null,
    clientSequence: h.clientSequence,
    staleSyncFailures: h.fakeHost.staleSyncFailures,
    hadOverlappingAcquire: h.hadOverlappingAcquire,
    hadFailAfterApply: h.hadFailAfterApply,
  };
};

const perform = async (h: DocsHarness, a: Act): Promise<Snap> => {
  switch (a.op) {
    case "reconnect": {
      if (h.reconnectsInFlight > 0) h.hadOverlappingAcquire = true;
      h.connected = false;
      h.clientSequence = 0;
      h.hadFailAfterApply = false;
      h.reconnectsInFlight++;
      const access = h.fakeHost.makeAccess();

      void h.docs
        .reconnect(access)
        .then(
          () => {
            h.connected = true;
            // Initial Open snapshot syncs as sequence 1.
            h.clientSequence = 1;
          },
          () => undefined
        )
        .finally(() => {
          h.reconnectsInFlight--;
        });

      await flushMicrotasks();
      break;
    }

    case "finish-acquire": {
      h.fakeHost.completeNextAcquire();
      await flushMicrotasks();
      break;
    }

    case "disconnect": {
      if (h.reconnectsInFlight > 0) h.hadOverlappingAcquire = true;
      h.docs.disconnect();
      h.connected = false;
      h.clientSequence = 0;
      h.hadFailAfterApply = false;
      await flushMicrotasks();
      break;
    }

    case "sync": {
      const previousVersion = h.docVersion;
      h.docVersion++;
      const version = h.docVersion;
      const failAfterApply = a.failAfterApply;

      const note = P.LanguageDocumentNotification.cases.Change.make({
        uri: DOC_URI,
        previousVersion,
        version,
        changes: [{ text: `const v = ${version};` }],
      });

      if (failAfterApply) {
        h.hadFailAfterApply = true;
        h.fakeHost.syncFailByVersion.set(version, true);
      }

      void h.docs.sync(note).then(
        () => {
          h.clientSequence++;
        },
        (err) => {
          if (!failAfterApply && err instanceof P.LanguageError && err.reason === "stale-document")
            h.fakeHost.staleSyncFailures++;
        }
      );

      await flushMicrotasks();
      break;
    }

    case "request": {
      h.requestSeq++;

      void h.docs
        .request({
          requestId: `req-${h.requestSeq}`,
          method: "textDocument/hover",
          params: {},
          deadline: 1000,
        })
        .catch(() => undefined);

      await flushMicrotasks();
      break;
    }
  }

  return snapshotOf(h);
};

const docsHost = host<DocsHarness, Act, Snap, Snap>({
  open: () => createHarness(),
  act: (h, a) => perform(h, a),
  observe: (h) => snapshotOf(h),
  close: (h) => {
    h.docs.disconnect();

    while (h.fakeHost.completeNextAcquire()) {
      // Drain deferred acquire promises so no handles linger after trial close.
    }
  },
});

export default test<Act, undefined, { docs: typeof docsHost }>({
  id: "lsp-documents-sync",
  maxSteps: 12,
  concurrency: 2,
  hosts: { docs: docsHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.docs;

    const list: Array<Choice<Act>> = [
      choice<Act>({ op: "reconnect" }, 2),
      choice<Act>({ op: "disconnect" }, 1),
    ];

    if (s.pendingAcquires > 0) list.push(choice<Act>({ op: "finish-acquire" }, 4));

    if (s.connected) {
      list.push(choice<Act>({ op: "sync", failAfterApply: false }, 3));
      list.push(choice<Act>({ op: "sync", failAfterApply: true }, 2));
      list.push(choice<Act>({ op: "request" }, 1));
    }

    return list;
  },
  act(w, a) {
    w.hosts.docs.send(a);
  },
  check(w) {
    const s = w.snapshots.docs;

    if (s.pendingAcquires === 0) {
      if (s.liveHostContexts > 1 && s.hadOverlappingAcquire)
        knownBug("lsp-reconnect-leaks-stale-context", { issue: "ENG-1441" });

      assert(
        s.liveHostContexts <= 1,
        "at-most-one-host-context",
        `host holds ${s.liveHostContexts} live contexts for one interest`
      );

      if (s.connected && s.hostAcceptedSequence !== null) {
        if (s.clientSequence !== s.hostAcceptedSequence && s.hadFailAfterApply)
          knownBug("lsp-deliver-error-after-apply-lags-sequence", { issue: "ENG-1441" });

        assert(
          s.clientSequence === s.hostAcceptedSequence,
          "client-host-sequence-match",
          `client sequence ${s.clientSequence} !== host accepted ${s.hostAcceptedSequence}`
        );
      }
    }

    if (s.staleSyncFailures > 0 && s.hadFailAfterApply)
      knownBug("lsp-deliver-error-after-apply-lags-sequence", { issue: "ENG-1441" });

    assert(
      s.staleSyncFailures === 0,
      "no-stale-sync-after-error",
      `${s.staleSyncFailures} subsequent syncs failed stale-document`
    );
  },
});
