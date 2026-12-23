import { expect } from "bun:test";
import { join } from "node:path";
import { Schema, Predicate } from "effect";
import {
  LanguageCheckout,
  ReviewCheckoutId,
  LanguageError,
  LanguageDocumentNotification,
  LanguageFeatureRequest,
  LanguageFeatureResult,
  LanguageSyncInput,
} from "@polaris/protocol";
import type { LanguageContextEvent, LanguageContextIdentity } from "@polaris/protocol";
import {
  providerReady,
  runtimeTest as test,
  settlementFixture as fixture,
} from "./cleanup.testing.ts";

function hover(
  context: LanguageContextIdentity,
  uri: string,
  requestId = "hover",
  version = 1,
  sequence = 1,
  held = false
) {
  return LanguageFeatureRequest.make({
    requestId,
    fence: { context, requiredSequence: sequence, documents: [{ uri, version }] },
    method: "textDocument/hover",
    params: { textDocument: { uri }, held },
    deadline: Date.now() + 10_000,
  });
}

test("demand-only startup, initialization configuration and typed ordered ack", async () => {
  const drafted = Promise.withResolvers<void>();

  // The server is not initialized until the draft has been opened and changed.
  const f = await fixture("ordinary", 10, undefined, undefined, (port) => ({
    ...port,
    write: async (bytes) => {
      await drafted.promise;
      await port.write(bytes);
    },
  }));

  try {
    const { context } = await f.acquire();
    expect(f.processes).toHaveLength(0);
    const ack = await f.open("one", context);
    expect(ack.acceptedSequence).toBe(1);
    await f.broker.sync(
      "one",
      LanguageSyncInput.make({
        context,
        sequence: 2,
        notification: LanguageDocumentNotification.cases.Change.make({
          uri: f.uri,
          previousVersion: 1,
          version: 2,
          changes: [{ text: "new😀" }],
        }),
      })
    );
    drafted.resolve();
    await providerReady(f, "one", context);
    const result = await f.broker.request("one", hover(context, f.uri, "hover", 2, 2));
    expect(Schema.is(LanguageFeatureResult)(result)).toBe(true);

    const value = Schema.decodeUnknownSync(
      Schema.Struct({
        text: Schema.String,
        version: Schema.Int,
        received: Schema.Array(Schema.String),
        configuration: Schema.Array(Schema.Json),
      })
    )(result.result);

    expect(value.text).toBe("new😀");
    expect(value.version).toBe(2);
    expect(value.received.indexOf("initialized")).toBeLessThan(
      value.received.indexOf("textDocument/didOpen")
    );
    expect(value.received.filter((x) => x === "textDocument/didOpen")).toHaveLength(1);
    expect(value.configuration).toEqual(["configured", null]);
  } finally {
    await f.dispose();
  }

  expect(f.processes.every((port) => port.exited !== undefined)).toBe(true);
});

test("two Clients share installed executable but never draft content or context ownership", async () => {
  const f = await fixture();

  try {
    const first = await f.acquire("one");
    const second = await f.acquire("two");
    await Promise.all([
      f.open("one", first.context, "one private"),
      f.open("two", second.context, "two private"),
    ]);
    await Promise.all([
      providerReady(f, "one", first.context),
      providerReady(f, "two", second.context),
    ]);
    const a = await f.broker.request("one", hover(first.context, f.uri));
    const b = await f.broker.request("two", hover(second.context, f.uri));
    expect(a.result).toHaveProperty("text", "one private");
    expect(b.result).toHaveProperty("text", "two private");
    await rejects(f.broker.request("two", hover(first.context, f.uri)), "not-owner");
    expect(f.processes).toHaveLength(2);
  } finally {
    await f.dispose();
  }
});

/** A fixture whose server stdin is watched: `sent(marker)` resolves once a frame containing it is written. */
async function watchedFixture() {
  const watchers: Array<{ marker: string; resolve: () => void }> = [];

  const f = await fixture("ordinary", 10, undefined, undefined, (port) => ({
    ...port,
    write: async (bytes) => {
      const text = new TextDecoder().decode(bytes);

      for (const watcher of watchers) if (text.includes(watcher.marker)) watcher.resolve();
      await port.write(bytes);
    },
  }));

  // Only frames written after the call count.
  const sent = (marker: string) => {
    const written = Promise.withResolvers<void>();
    watchers.push({ marker, resolve: written.resolve });

    return written.promise;
  };

  return { ...f, sent };
}

test("typing invalidates in-flight results; explicit cancel and stale queue cuts reject", async () => {
  const f = await watchedFixture();

  try {
    const { context } = await f.acquire();
    await f.open("one", context);
    await providerReady(f, "one", context);
    const slowSent = f.sent("textDocument/hover");
    const pending = f.broker.request("one", hover(context, f.uri, "slow", 1, 1, true));

    const rejected = pending.then(
      () => "resolved",
      (error: LanguageError) => Schema.decodeUnknownSync(LanguageError)(error).reason
    );

    await slowSent;
    await f.broker.sync(
      "one",
      LanguageSyncInput.make({
        context,
        sequence: 2,
        notification: LanguageDocumentNotification.cases.Change.make({
          uri: f.uri,
          previousVersion: 1,
          version: 2,
          changes: [{ text: "changed" }],
        }),
      })
    );
    expect(await rejected).toBe("cancelled");
    await rejects(f.broker.request("one", hover(context, f.uri)), "stale-document");
    const cancelSent = f.sent("textDocument/hover");
    const cancellation = f.broker.request("one", hover(context, f.uri, "cancel", 2, 2, true));

    const cancelled = cancellation.then(
      () => "resolved",
      (error: LanguageError) => Schema.decodeUnknownSync(LanguageError)(error).reason
    );

    await cancelSent;
    f.broker.cancel("one", context, "cancel");
    expect(await cancelled).toBe("cancelled");
    const controller = new AbortController();
    controller.abort();
    await rejects(
      f.broker.request("one", hover(context, f.uri, "aborted", 2, 2), controller.signal),
      "cancelled"
    );
    await rejects(f.broker.request("one", hover(context, f.uri, "future", 2, 3)), "stale-document");
  } finally {
    await f.dispose();
  }
});

test("an explicit cancel reaches a request still waiting to be sent to the server", async () => {
  const f = await watchedFixture();

  try {
    const { context } = await f.acquire();
    await f.open("one", context);
    await providerReady(f, "one", context);
    let sent = false;
    void f.sent("textDocument/hover").then(() => (sent = true));
    const queued = f.broker.request("one", hover(context, f.uri, "queued", 1, 1, true));
    f.broker.cancel("one", context, "queued");
    await rejects(queued, "cancelled");
    expect(sent).toBe(false);
  } finally {
    await f.dispose();
  }
});

test("restart retains drafts while disconnect clears snapshots and generation-bound operations", async () => {
  const f = await fixture();

  try {
    const original = await f.acquire();
    await f.open("one", original.context);
    await providerReady(f, "one", original.context);
    const restart = await f.broker.restart("one", original.context);
    expect(restart.context.generation).toBeGreaterThan(original.context.generation);
    expect(restart.ack.documents).toHaveLength(1);
    await rejects(f.broker.request("one", hover(original.context, f.uri)), "stale-generation");
    await providerReady(f, "one", restart.context);
    expect((await f.broker.request("one", hover(restart.context, f.uri))).result).toHaveProperty(
      "text",
      "draft"
    );
    f.broker.disconnect("one");
    const reconnected = await f.acquire();
    expect(reconnected.context.generation).toBeGreaterThan(restart.context.generation);
    expect(reconnected.ack.acceptedSequence).toBe(0);
    await f.open("one", reconnected.context, "fresh");
    await providerReady(f, "one", reconnected.context);
    expect(
      (await f.broker.request("one", hover(reconnected.context, f.uri))).result
    ).toHaveProperty("text", "fresh");
  } finally {
    await f.dispose();
  }
});

function idleFeed(f: Awaited<ReturnType<typeof fixture>>, context: LanguageContextIdentity) {
  const signal = AbortSignal.timeout(10_000);
  const feed = f.broker.watch(context.clientId, context, signal)[Symbol.asyncIterator]();

  return { feed, signal };
}

async function idleReplacement(feed: AsyncIterator<LanguageContextEvent>) {
  for (;;) {
    const event = await feed.next();

    if (event.done) throw new Error("Context ended without an idle replacement");

    if (Predicate.isTagged(event.value, "Replaced")) {
      expect(event.value.runtime).toMatchObject({ reason: "no-demand" });

      return;
    }
  }
}

async function idleCleanup({ feed, signal }: ReturnType<typeof idleFeed>) {
  while (!(await feed.next()).done) {
    // The stopped runtime event may be queued before the feed ends.
  }

  signal.throwIfAborted();
}

test("open documents retain process across view release; last close cleans process after grace", async () => {
  const armed: string[] = [];

  const f = await fixture("ordinary", 10, ({ event, contextId }) => {
    if (event.type === "empty") armed.push(contextId);
  });

  try {
    const { context } = await f.acquire();
    await f.open("one", context);
    await providerReady(f, "one", context);
    await f.broker.release("one", context, "file");
    expect(armed).toEqual([]);
    expect(f.broker.stats().processes).toBe(1);
    const idle = idleFeed(f, context);
    await f.broker.sync(
      "one",
      LanguageSyncInput.make({
        context,
        sequence: 2,
        notification: LanguageDocumentNotification.cases.Close.make({ uri: f.uri, version: 1 }),
      })
    );

    await idleReplacement(idle.feed);
    await idleCleanup(idle);
    await f.broker.disconnectAndWait("one");
    expect(f.broker.stats().contexts).toBe(0);
    expect(f.broker.stats().cleanup).toBe(0);
    expect(f.broker.stats().processSlots).toBe(0);
  } finally {
    await f.dispose();
  }
});

test("trust revocation fences long-lived generations and prevents any untrusted spawn", async () => {
  const f = await fixture();

  try {
    const { context } = await f.acquire();
    f.revoke();
    await rejects(f.open("one", context), "stale-generation");
    expect(f.processes).toHaveLength(0);
    const next = await f.acquire();
    await rejects(f.open("one", next.context), "awaiting-trust");
    f.grant();
    const trusted = await f.acquire();
    await f.open("one", trusted.context);
    await providerReady(f, "one", trusted.context);
    f.revoke();
    await rejects(f.broker.request("one", hover(trusted.context, f.uri)), "stale-generation");
  } finally {
    await f.dispose();
  }
});

async function rejects(operation: Promise<unknown>, reason: string) {
  const outcome = await operation.then(
    () => "resolved",
    (error: LanguageError) => Schema.decodeUnknownSync(LanguageError)(error).reason
  );

  expect(outcome).toBe(reason);
}

test("one Client uses separate processes and drafts for Workspace and Worktree", async () => {
  const f = await fixture();

  try {
    const workspace = await f.acquire();
    const worktreeUri = new URL("file.ts", new URL(`file://${f.worktreeRoot}/`)).href;

    const worktree = await f.broker.acquire("one", {
      clientId: "one",
      contextId: "worktree",
      interestId: "file",
      checkout: f.worktree,
      path: `${f.worktreeRoot}/file.ts`,
      providerId: "fake",
      settings: f.settings,
    });

    await f.open("one", workspace.context, "workspace draft");
    await f.broker.sync(
      "one",
      LanguageSyncInput.make({
        context: worktree.context,
        sequence: 1,
        notification: LanguageDocumentNotification.cases.Open.make({
          uri: worktreeUri,
          languageId: "typescript",
          version: 1,
          text: "worktree draft",
        }),
      })
    );
    await Promise.all([
      providerReady(f, "one", workspace.context),
      providerReady(f, "one", worktree.context),
    ]);
    expect((await f.broker.request("one", hover(workspace.context, f.uri))).result).toHaveProperty(
      "text",
      "workspace draft"
    );
    expect(
      (await f.broker.request("one", hover(worktree.context, worktreeUri))).result
    ).toHaveProperty("text", "worktree draft");
    expect(f.processes).toHaveLength(2);
  } finally {
    await f.dispose();
  }
});

test("malformed actual server output invalidates generation and cleans child", async () => {
  const f = await fixture("malformed");

  try {
    const original = await f.acquire();
    await f.open("one", original.context);
    let current = await f.acquire();
    // Deadlines, not iteration counts: each respawn takes longer on a loaded runner.
    const regenerated = Date.now() + 10_000;

    while (Date.now() < regenerated && current.context.generation === original.context.generation) {
      await Bun.sleep(5);
      current = await f.acquire();
    }

    expect(current.context.generation).toBeGreaterThan(original.context.generation);
    expect(current.ack.documents).toHaveLength(1);

    const stopped = Date.now() + 10_000;

    while (Date.now() < stopped && !Predicate.isTagged((await f.acquire()).runtime, "Stopped"))
      await Bun.sleep(5);
    expect((await f.acquire()).runtime).toHaveProperty("reason", "crash-budget");
    expect(f.broker.stats().processes).toBe(0);
  } finally {
    await f.dispose();
  }
});

test("grace cleanup waits for every Client and preserves a newly acquired context", async () => {
  const teardown = Promise.withResolvers<void>();
  const armed: string[] = [];

  const f = await fixture(
    "ordinary",
    10,
    ({ event, contextId }) => {
      if (event.type === "empty") armed.push(contextId);
    },
    undefined,
    (port) => ({
      ...port,
      stop: async (graceful) => {
        await port.stop(graceful);

        if (graceful) await teardown.promise;
      },
    })
  );

  try {
    const first = await f.acquire("one");
    const second = await f.acquire("two");
    await f.open("one", first.context);
    await f.open("two", second.context, "other Client");
    await providerReady(f, "one", first.context);
    await providerReady(f, "two", second.context);
    const firstIdle = idleFeed(f, first.context);
    const secondIdle = idleFeed(f, second.context);
    await f.broker.release("one", first.context, "file");
    await f.broker.sync(
      "one",
      LanguageSyncInput.make({
        context: first.context,
        sequence: 2,
        notification: LanguageDocumentNotification.cases.Close.make({ uri: f.uri, version: 1 }),
      })
    );

    expect(armed).toEqual([]);
    expect(f.broker.stats().contexts).toBe(2);
    await f.broker.sync("two", {
      context: second.context,
      sequence: 2,
      notification: LanguageDocumentNotification.cases.Close.make({ uri: f.uri, version: 1 }),
    });
    await f.broker.release("two", second.context, "file");

    await Promise.all([idleReplacement(firstIdle.feed), idleReplacement(secondIdle.feed)]);
    expect(f.broker.stats().contexts).toBe(0);
    expect(f.broker.stats().processSlots).toBe(2);
    const replacement = await f.acquire("one");
    expect(replacement.context.generation).toBeGreaterThan(first.context.generation);
    await f.open("one", replacement.context, "replacement");
    await providerReady(f, "one", replacement.context);

    teardown.resolve();
    await Promise.all([idleCleanup(firstIdle), idleCleanup(secondIdle)]);
    expect(f.broker.stats().processSlots).toBe(1);
    expect(f.broker.snapshot("one", replacement.context).ack.documents).toHaveLength(1);
    await rejects(f.broker.request("two", hover(second.context, f.uri)), "stale-generation");
  } finally {
    teardown.resolve();
    await f.dispose();
  }
});

test("disconnect fences in-flight discovery without cancelling another Client", async () => {
  let release: (() => void) | undefined;

  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const f = await fixture("ordinary", 10, undefined, gate);

  try {
    const lost = rejects(f.acquire("one"), "not-connected");
    const other = f.acquire("two");
    f.broker.disconnect("one");
    release?.();
    await lost;
    expect((await other).context.clientId).toBe("two");
    expect(f.broker.stats().contexts).toBe(1);
    expect(f.broker.stats().acquiring).toBe(0);
  } finally {
    release?.();
    await f.dispose();
  }
});

test("checkout and Workspace restarts preserve edited drafts and isolate another Client", async () => {
  const f = await fixture();

  try {
    const one = await f.acquire("one");
    const two = await f.acquire("two");
    await f.open("one", one.context, "one unsaved");
    await f.open("two", two.context, "two unsaved");
    await providerReady(f, "one", one.context);
    await providerReady(f, "two", two.context);

    const changed = await f.broker.sync("one", {
      context: one.context,
      sequence: 2,
      notification: LanguageDocumentNotification.cases.Change.make({
        uri: f.uri,
        previousVersion: 1,
        version: 2,
        changes: [{ text: "latest unsaved" }],
      }),
    });

    const restarted = await f.broker.restartMatching(
      "one",
      one.context.checkout,
      one.context.checkout.workspaceId,
      "fake"
    );

    expect(restarted).toHaveLength(1);
    const current = restarted[0]!;
    expect(current.ack.documents).toEqual(changed.documents);
    expect(current.ack.acceptedSequence).toBe(2);
    await providerReady(f, "one", current.context);
    expect(
      (await f.broker.request("one", hover(current.context, f.uri, "latest", 2, 2))).result
    ).toHaveProperty("text", "latest unsaved");
    expect(f.broker.snapshot("two", two.context).context).toEqual(two.context);
    expect(
      await f.broker.restartMatching(
        "one",
        one.context.checkout,
        one.context.checkout.workspaceId,
        "absent"
      )
    ).toEqual([]);
    const all = await f.broker.restartMatching("one", null, one.context.checkout.workspaceId);
    expect(all).toHaveLength(1);
    await rejects(
      f.broker.request("one", hover(current.context, f.uri, "stale", 2, 2)),
      "stale-generation"
    );
    expect((await f.broker.request("two", hover(two.context, f.uri))).result).toHaveProperty(
      "text",
      "two unsaved"
    );
  } finally {
    await f.dispose();
  }
});

test("Workspace interpreter selection restarts both Clients' basedpyright drafts and preserves Ruff", async () => {
  const f = await fixture("ordinary", 10, undefined, undefined, undefined, false, {
    providerId: "basedpyright",
  });

  try {
    const one = await f.acquire("one");
    const two = await f.acquire("two");

    const ruff = await f.broker.acquire("one", {
      clientId: "one",
      contextId: "lint",
      checkout: f.checkout,
      path: join(f.root, "file.ts"),
      providerId: "ruff",
      settings: f.settings,
      interestId: "file",
    });

    await f.open("one", one.context, "one private draft");
    await f.open("two", two.context, "two private draft");
    await f.open("one", ruff.context, "lint draft");
    await Promise.all([
      providerReady(f, "one", one.context),
      providerReady(f, "two", two.context),
      providerReady(f, "one", ruff.context),
    ]);

    const restarted = await f.broker.restartMatching(
      null,
      null,
      f.checkout.workspaceId,
      "basedpyright"
    );

    expect(restarted).toHaveLength(2);

    for (const current of restarted) {
      const client = current.context.clientId;
      const text = client === "one" ? "one private draft" : "two private draft";

      expect(current.ack.documents).toEqual([{ uri: f.uri, version: 1 }]);
      expect(current.ack.acceptedSequence).toBe(1);
      await providerReady(f, client, current.context);
      expect((await f.broker.request(client, hover(current.context, f.uri))).result).toHaveProperty(
        "text",
        text
      );
    }

    expect(f.broker.snapshot("one", ruff.context).context).toEqual(ruff.context);
  } finally {
    await f.dispose();
  }
});

test("selection-scoped restarts include Worktrees and isolate Review Checkouts", async () => {
  const f = await fixture();

  try {
    const workspace = await f.acquire("one");

    const reviewCheckout = LanguageCheckout.cases.ReviewCheckout.make({
      workspaceId: f.checkout.workspaceId,
      reviewCheckoutId: ReviewCheckoutId.make("review"),
      path: f.root,
    });

    const acquire = (checkout: LanguageCheckout, contextId: string) =>
      f.broker.acquire("one", {
        clientId: "one",
        contextId,
        checkout,
        path: join(checkout.path, "file.ts"),
        providerId: "fake",
        settings: f.settings,
        interestId: "file",
      });

    const worktree = await acquire(f.worktree, "tree");
    const review = await acquire(reviewCheckout, "review");

    const restarted = await f.broker.restartMatching(
      null,
      null,
      f.checkout.workspaceId,
      "fake",
      f.checkout
    );

    expect(restarted).toHaveLength(2);
    expect(restarted.map((x) => x.context.contextId)).toEqual([
      workspace.context.contextId,
      worktree.context.contextId,
    ]);
    expect(restarted[0]!.context.generation).toBeGreaterThan(workspace.context.generation);
    expect(restarted[1]!.context.generation).toBeGreaterThan(worktree.context.generation);
    expect(f.broker.snapshot("one", review.context).context).toEqual(review.context);

    const reviewRestart = await f.broker.restartMatching(
      null,
      null,
      f.checkout.workspaceId,
      "fake",
      reviewCheckout
    );

    expect(reviewRestart).toHaveLength(1);
    expect(reviewRestart[0]?.context.checkout).toEqual(reviewCheckout);
  } finally {
    await f.dispose();
  }
});
