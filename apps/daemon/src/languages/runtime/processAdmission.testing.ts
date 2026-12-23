import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  HostId,
  LanguageCheckout,
  LanguageDocumentNotification,
  LanguageEffectiveSettings,
  LanguageFormatterSelection,
  LanguageJsonRpcRequest,
  WorkspaceId,
  type LanguageContextIdentity,
  type LanguageContextEvent,
} from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { createProjectDiscovery } from "../discovery/index.ts";
import { encodeFrame, LspFramer, type ProcessPort } from "../transport/index.ts";
import { createLanguageBroker, type BrokerOptions } from "./index.ts";

function server(onStop?: () => Promise<void>): ProcessPort {
  const decoder = new LspFramer();
  const exited = Promise.withResolvers<number>();
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;

  return {
    pid: 1,
    stdout: new ReadableStream<Uint8Array>({
      start: (controller) => {
        output = controller;
      },
    }),
    stderr: new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
    exited: exited.promise,
    write: async (bytes) => {
      for (const message of decoder.push(bytes)) {
        if (!Schema.is(LanguageJsonRpcRequest)(message)) continue;

        const result =
          message.method === "initialize"
            ? { capabilities: { textDocumentSync: { openClose: true, change: 1 } } }
            : null;

        output?.enqueue(encodeFrame({ jsonrpc: "2.0", id: message.id, result }));
      }
    },
    stop: () => {
      exited.resolve(0);

      return onStop?.() ?? Promise.resolve();
    },
  };
}

async function waitForRuntime(
  events: AsyncIterable<LanguageContextEvent>,
  contextId: string,
  tag: "Ready" | "Failed"
) {
  for await (const event of events) {
    if (
      (Predicate.isTagged(event, "RuntimeChanged") || Predicate.isTagged(event, "Snapshot")) &&
      Predicate.isTagged(event.runtime, tag)
    )
      return event.runtime;
  }

  throw new Error(`Context ${contextId} did not reach ${tag}`);
}

interface FixtureOptions extends Pick<
  BrokerOptions,
  "processLimit" | "observeLifecycle" | "retirementDeadlineMs" | "connectionCloseDeadlineMs"
> {
  beforeReserve?: () => void;
  onStop?: () => Promise<void>;
}

export async function admissionFixture({ beforeReserve, onStop, ...options }: FixtureOptions = {}) {
  const root = tempDir("language-admission-");
  const path = join(root, "file.ts");
  await writeFile(path, "saved");
  const uri = pathToFileURL(path).href;

  const checkout = LanguageCheckout.cases.Workspace.make({
    workspaceId: WorkspaceId.make("workspace"),
    path: root,
  });

  const canonical = { checkout, root, workspaceRoot: root };

  const discovery = createProjectDiscovery({
    registry: async () => ({ checkout, workspacePath: root }),
  });

  const settings = LanguageEffectiveSettings.make({
    settings: {},
    revision: 0,
    formatOnSave: true,
    formatter: LanguageFormatterSelection.cases.None.make({}),
    providers: ["fake"],
    origins: {},
  });

  let spawnCount = 0;

  const broker = createLanguageBroker({
    ...options,
    hostId: HostId.make("host"),
    graceMs: 60_000,
    discover: discovery.discover,
    invalidateDiscovery: discovery.invalidate,
    requireTrust: async () => canonical,
    reserveLaunch: async () => {
      beforeReserve?.();

      return {
        selectionIdentity: "fake-selection",
        validate: async () => {},
        assertCurrent: () => {},
        release: async () => {},
      };
    },
    resolveLaunch: async () => ({
      executable: process.execPath,
      args: [],
      cwd: root,
      environment: {},
    }),
    spawn: () => {
      spawnCount++;

      return server(onStop);
    },
  });

  const acquire = (clientId = "one", providerId = "fake", effective = settings) =>
    broker.acquire(clientId, {
      clientId,
      contextId: clientId,
      checkout,
      path,
      providerId,
      interestId: "file",
      settings: effective,
    });

  const open = (context: LanguageContextIdentity, text = "draft") =>
    broker.sync(context.clientId, {
      context,
      sequence: 1,
      notification: LanguageDocumentNotification.cases.Open.make({
        uri,
        languageId: "typescript",
        version: 1,
        text,
      }),
    });

  async function runtimeAfter<A>(
    context: LanguageContextIdentity,
    tag: "Ready" | "Failed",
    action: () => Promise<A>
  ) {
    const abort = new AbortController();
    const events = broker.watch(context.clientId, context, abort.signal);
    const guard = setTimeout(() => abort.abort(), 10_000);

    try {
      const [runtime] = await Promise.all([
        waitForRuntime(events, context.contextId, tag),
        action(),
      ]);

      return runtime;
    } finally {
      clearTimeout(guard);
      abort.abort();
    }
  }

  return {
    broker,
    checkout,
    settings,
    uri,
    acquire,
    open,
    runtimeAfter,
    openReady: (context: LanguageContextIdentity) =>
      runtimeAfter(context, "Ready", () => open(context)),
    spawnCount: () => spawnCount,
  };
}

export function holdProcessStop() {
  const entered = Promise.withResolvers<void>();
  const raw = Promise.withResolvers<void>();

  return {
    entered: entered.promise,
    stop: () => {
      entered.resolve();

      return raw.promise;
    },
    release: () => {
      raw.resolve();

      // Admission attached its reservation release before the test awaits this same promise.
      return raw.promise;
    },
  };
}
