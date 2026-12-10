import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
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
  | { readonly op: "reconnect"; readonly abortRejects: boolean }
  | { readonly op: "finish-acquire"; readonly index: number }
  | { readonly op: "disconnect" }
  | { readonly op: "sync"; readonly failAfterApply: boolean }
  | { readonly op: "request" };

interface HostContextState {
  readonly context: P.LanguageContextIdentity;
  readonly interests: Set<string>;
  acceptedSequence: number;
  readonly versions: Map<string, number>;
}

interface Snap {
  readonly connected: boolean;
  readonly quiet: boolean;
  readonly pendingAcquires: number;
  readonly hostInterests: number;
  readonly hostAcceptedSequence: number | null;
  readonly clientSequence: number;
  readonly staleSyncFailures: number;
  readonly hadOverlappingAcquire: boolean;
  readonly hadFailAfterApply: boolean;
}

type ContextSnapshot = (typeof P.LanguageContextSnapshot)["Type"];

interface DeferredAcquire {
  readonly interestId: string;
  readonly resolve: (snapshot: ContextSnapshot) => void;
}

const continuesHostVersion = (state: HostContextState, note: P.LanguageDocumentNotification) =>
  !Predicate.isTagged(note, "Change") || state.versions.get(note.uri) === note.previousVersion;

/** Like the Daemon's broker: one identity per live context, reused by every acquire; interests are a set. */
class FakeLanguageHost {
  nextGeneration = 0;
  entry: HostContextState | null = null;
  readonly pendingAcquires: Array<DeferredAcquire> = [];
  readonly syncFailByVersion = new Map<number, boolean>();
  staleSyncFailures = 0;

  /** abortRejects mirrors the production RPC adapter, which rejects on abort before a late success. */
  makeAccess(abortRejects: boolean): LanguageAccess {
    const controller = new AbortController();

    const invoke: LanguageTransport["invoke"] = async (method, input, signal) => {
      if (method === "languages.context.acquire") {
        const req = decodeLanguage(P.AcquireLanguageContext.payloadSchema, input);
        const deferred = Promise.withResolvers<ContextSnapshot>();
        this.pendingAcquires.push({ interestId: req.interestId, resolve: deferred.resolve });

        if (abortRejects)
          signal.addEventListener("abort", () => deferred.reject(languageFailure("cancelled")), {
            once: true,
          });

        return deferred.promise;
      }

      if (method === "languages.context.release") {
        const req = decodeLanguage(P.ReleaseLanguageContext.payloadSchema, input);
        const entry = this.owned(req.context);
        entry.interests.delete(req.interestId);

        if (entry.interests.size === 0) this.entry = null;

        return undefined;
      }

      if (method === "languages.document.sync")
        return this.sync(decodeLanguage(P.SyncLanguageDocument.payloadSchema, input));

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

  private owned(context: P.LanguageContextIdentity): HostContextState {
    if (this.entry === null || this.entry.context.generation !== context.generation)
      throw languageFailure("not-owner");

    return this.entry;
  }

  private sync(req: (typeof P.SyncLanguageDocument)["payloadSchema"]["Type"]): P.LanguageSyncAck {
    const state = this.owned(req.context);

    if (req.sequence !== state.acceptedSequence + 1) throw languageFailure("stale-document");

    if (!continuesHostVersion(state, req.notification)) throw languageFailure("stale-document");

    state.acceptedSequence = req.sequence;

    if (Predicate.isTagged(req.notification, "Close")) state.versions.delete(req.notification.uri);
    else state.versions.set(req.notification.uri, req.notification.version);

    const failNow = Predicate.isTagged(req.notification, "Change")
      ? (this.syncFailByVersion.get(req.notification.version) ?? false)
      : false;

    if (failNow) throw new Error("transport failed after host applied sync");

    return this.ack(state);
  }

  private ack(state: HostContextState) {
    const documents = [...state.versions.entries()].map(([uri, version]) => ({ uri, version }));

    return P.LanguageSyncAck.make({
      context: state.context,
      acceptedSequence: state.acceptedSequence,
      documents,
    });
  }

  completeAcquire(index: number): boolean {
    const [next] = this.pendingAcquires.splice(index, 1);

    if (next === undefined) return false;

    this.entry ??= {
      context: P.LanguageContextIdentity.make({
        hostId,
        clientId: "client",
        contextId: "context",
        checkout,
        projectRoot: "/fixture",
        providerId: "typescript",
        configurationFingerprint: "a".repeat(64),
        generation: ++this.nextGeneration,
      }),
      interests: new Set(),
      acceptedSequence: 0,
      versions: new Map(),
    };

    this.entry.interests.add(next.interestId);

    next.resolve(
      P.LanguageContextSnapshot.make({
        context: this.entry.context,
        ack: this.ack(this.entry),
        limits: LIMITS,
        runtime: P.LanguageRuntime.cases.Starting.make({}),
      })
    );

    return true;
  }
}

interface DocsHarness {
  readonly fakeHost: FakeLanguageHost;
  readonly docs: LanguageDocuments;
  docVersion: number;
  connected: boolean;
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
    requestSeq: 0,
    reconnectsInFlight: 0,
    hadOverlappingAcquire: false,
    hadFailAfterApply: false,
  };
};

const flushMicrotasks = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

const snapshotOf = (h: DocsHarness): Snap => {
  const entry = h.fakeHost.entry;

  return {
    connected: h.connected,
    quiet: h.reconnectsInFlight === 0 && h.fakeHost.pendingAcquires.length === 0,
    pendingAcquires: h.fakeHost.pendingAcquires.length,
    hostInterests: entry?.interests.size ?? 0,
    hostAcceptedSequence: entry?.acceptedSequence ?? null,
    clientSequence: h.docs.acceptedSequence ?? 0,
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
      h.hadFailAfterApply = false;
      h.reconnectsInFlight++;
      const access = h.fakeHost.makeAccess(a.abortRejects);

      void h.docs
        .reconnect(access)
        .then(
          () => {
            h.connected = true;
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
      h.fakeHost.completeAcquire(a.index);
      await flushMicrotasks();
      break;
    }

    case "disconnect": {
      if (h.reconnectsInFlight > 0) h.hadOverlappingAcquire = true;
      h.docs.disconnect();
      h.connected = false;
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
        () => undefined,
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

    while (h.fakeHost.completeAcquire(0)) {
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
      choice<Act>({ op: "reconnect", abortRejects: true }, 1),
      choice<Act>({ op: "reconnect", abortRejects: false }, 1),
      choice<Act>({ op: "disconnect" }, 1),
    ];

    for (let index = 0; index < s.pendingAcquires; index++)
      list.push(choice<Act>({ op: "finish-acquire", index }, index === 0 ? 4 : 2));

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

    if (s.quiet) {
      assert(
        s.hostInterests <= 1,
        "at-most-one-host-interest",
        `host holds ${s.hostInterests} interests for one editor`
      );

      assert(
        s.connected || s.hostInterests === 0,
        "no-interest-after-disconnect",
        `disconnected Client left ${s.hostInterests} interests on the Host`
      );

      assert(
        !s.connected || s.hostInterests === 1,
        "connected-holds-interest",
        "a late release dropped the interest the connected Client holds"
      );

      if (s.connected && s.hostAcceptedSequence !== null) {
        assert(
          s.clientSequence === s.hostAcceptedSequence,
          "client-host-sequence-match",
          `client sequence ${s.clientSequence} !== host accepted ${s.hostAcceptedSequence}`
        );
      }
    }

    assert(
      s.staleSyncFailures === 0,
      "no-stale-sync-after-error",
      `${s.staleSyncFailures} subsequent syncs failed stale-document`
    );
  },
});
