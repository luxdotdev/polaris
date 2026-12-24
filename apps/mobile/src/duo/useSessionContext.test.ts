/** The Duo's second half, mounted: one session's thread, folder and focused Turn's diff. */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  BlobId,
  type GitDiff,
  GitError,
  ReviewSubject,
  type RiskSummary,
  type Turn,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { Rpc } from "effect/rpc";
import { mount } from "../hookHarness.testing.ts";
import type { HostConnection, LiveHost } from "../runtime/hostConnection.ts";
import {
  type FakeHost,
  finding,
  makeFakeHost,
  sessionId,
  snapshot,
  summaryAt,
  turn,
} from "../thread/daemon.testing.ts";
import { threadKey, threads } from "../thread/threads.ts";
import { WAITING_TEST_MS } from "../thread/until.testing.ts";
import { useSessionContext, useTurnFiles } from "./useSessionContext.ts";

setDefaultTimeout(WAITING_TEST_MS);

/** Resolves once `ok` holds; the test's own timeout ends one that never does. */
const until = async (ok: () => boolean) => {
  while (!ok()) await new Promise((done) => setTimeout(done, 1));
};

/** A live Host of only the parts a hook under test reads. */
const liveOf = (parts: Pick<LiveHost, "client"> & Partial<LiveHost>): LiveHost => {
  const live: Partial<LiveHost> = { epoch: 1, capabilities: [], ...parts };

  // SAFETY: the thread's source and `useTurnFiles` read only these.
  return live as LiveHost;
};

/** A Host's connection whose live client comes and goes. */
const connectionTo = (hostId: string, host: FakeHost) => {
  const listeners = new Set<() => void>();

  const up = liveOf({
    // SAFETY: the thread calls only the RPCs the fake Host answers.
    client: host.live.current() as LiveHost["client"],
  });

  let live: LiveHost | null = up;

  const connection: Partial<HostConnection> = {
    hostId,
    teammate: null,
    live: () => live,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };

  const set = (next: LiveHost | null) => {
    live = next;
    listeners.forEach((listener) => listener());
  };

  return {
    // SAFETY: the hook and the thread's source read only the members above.
    connection: connection as HostConnection,
    goAway: () => set(null),
    comeBack: () => set(up),
    listeners,
  };
};

const withHost = (run: (host: FakeHost) => Promise<void>) =>
  Effect.runPromise(
    Effect.scoped(Effect.flatMap(makeFakeHost(), (host) => Effect.promise(() => run(host))))
  );

describe("a session's context, mounted", () => {
  test("it reads the session and its Workspace's folder, and keeps them while the Host is away", () =>
    withHost(async (host) => {
      const link = connectionTo("context-reads", host);
      const pane = mount(() => useSessionContext(link.connection, sessionId));

      expect(pane.current()).toMatchObject({ fold: null, workspacePath: null });
      await Effect.runPromise(host.push(snapshot([{ turn: turn(0) }])));
      await until(() => pane.current().workspacePath !== null);

      expect(pane.current().fold?.turns.map((t) => t.turn.id)).toEqual([turn(0).id]);
      expect(pane.current().workspacePath).toBe("/repo");

      link.goAway();

      expect(pane.current().live).toBeNull();
      expect(pane.current().fold?.session.id).toBe(sessionId);
      expect(pane.current().workspacePath).toBe("/repo");
      pane.unmount();
    }));

  test("opened while the Host is away, it reads the session once the Host is back", () =>
    withHost(async (host) => {
      const link = connectionTo("context-late", host);

      link.goAway();
      const pane = mount(() => useSessionContext(link.connection, sessionId));

      await Effect.runPromise(host.push(snapshot([{ turn: turn(0) }])));
      await pane.settle();
      expect(pane.current().fold).toBeNull();
      link.comeBack();
      await until(() => pane.current().fold !== null);

      expect(pane.current().fold?.session.id).toBe(sessionId);
      pane.unmount();
    }));

  test("another Host's pane shows nothing of the session before it", () =>
    withHost(async (host) => {
      const first = connectionTo("context-first", host);
      let shown: HostConnection | null = first.connection;
      const pane = mount(() => useSessionContext(shown, sessionId));

      await Effect.runPromise(host.push(snapshot([{ turn: turn(0) }])));
      await until(() => pane.current().workspacePath !== null);
      shown = null;
      pane.rerender();

      expect(pane.current()).toEqual({
        live: null,
        fold: null,
        findings: [],
        workspacePath: null,
        workspaceRead: false,
      });
      pane.unmount();
    }));

  test("closing the pane lets the thread go, so an idle one closes", () =>
    withHost(async (host) => {
      const link = connectionTo("context-closes", host);
      const key = threadKey("context-closes", sessionId);
      const pane = mount(() => useSessionContext(link.connection, sessionId));

      await Effect.runPromise(host.push(snapshot([{ turn: turn(0) }])));
      await until(() => pane.current().fold !== null);
      const held = threads.acquire(key, null);

      expect(held).not.toBeNull();
      held?.release();
      pane.unmount();

      expect(threads.acquire(key, null)).toBeNull();
      expect(link.listeners.size).toBe(0);
    }));
});

/** One file's patch, whose only added line is `text`. */
const patchOf = (path: string, text: string) =>
  [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1,1 +1,2 @@",
    " kept",
    `+${text}`,
    "",
  ].join("\n");

type DiffReply = Rpc.Success<typeof GitDiff>;

/** A Host whose `git.diff` waits for the test to answer it, by the Turn it was asked for. */
const diffHost = (summary: RiskSummary | null = null) => {
  const asked: Array<string> = [];
  const waiting = new Map<string, (patch: string | null) => void>();
  const patches = new Map<string, string>();

  type Client = LiveHost["client"];

  const client: Partial<Client> = {
    // SAFETY: a call's plain form is the only one the hook uses, and it asks for a Turn's diff.
    "git.diff": (({ spec }: { readonly spec: { readonly turnId: string } }) =>
      Effect.callback<DiffReply, GitError>((resume) => {
        asked.push(spec.turnId);
        const blobId = BlobId.make(`${spec.turnId}-${asked.length}`);

        waiting.set(spec.turnId, (patch) => {
          if (patch === null)
            return resume(Effect.fail(new GitError({ cwd: "/repo", message: "git exited 128" })));
          patches.set(blobId, patch);
          resume(Effect.succeed({ blobId, size: patch.length, files: 1, fileIndex: [] }));
        });
      })) as Client["git.diff"],
    // SAFETY: as above, answering every ask with the one summary.
    "review.riskSummary": (() => Effect.succeed(summary)) as Client["review.riskSummary"],
  };

  const blobs: Partial<LiveHost["blobs"]> = {
    take: (id: BlobId) => Effect.sync(() => new TextEncoder().encode(patches.get(id) ?? "")),
  };

  return {
    live: liveOf({
      // SAFETY: `useTurnFiles` calls only these two RPCs, and `take`.
      client: client as Client,
      // SAFETY: as above.
      blobs: blobs as LiveHost["blobs"],
      capabilities: ["review.turn-summary"],
    }),
    asked,
    /** Answers the latest diff asked for `turnId`; null fails it. */
    answer: (turnId: string, patch: string | null) => waiting.get(turnId)?.(patch),
  };
};

describe("the focused Turn's diff, mounted (18-5)", () => {
  const ended = (index: number, head: string, fields: Partial<Turn> = {}) =>
    turn(index, { checkpointAfter: head, checkpointAfterCommit: head, ...fields });

  /** The Risk Summary the Host has for a Turn alone. */
  const summaryOf = ({ id, checkpointAfterCommit }: Turn) =>
    summaryAt(
      checkpointAfterCommit ?? "",
      [finding()],
      ReviewSubject.cases.SessionTurns.make({ sessionId, firstTurnId: id, lastTurnId: id })
    );

  const open = (first: { readonly live: LiveHost | null; readonly turn: Turn | null }) => {
    let props = first;
    const pane = mount(() => useTurnFiles(props.live, "/repo", "/repo", props.turn));

    return {
      files: pane.current,
      unmount: pane.unmount,
      settle: pane.settle,
      show: (next: Partial<typeof first>) => {
        props = { ...props, ...next };
        pane.rerender();
      },
    };
  };

  const paths = (files: ReturnType<ReturnType<typeof open>["files"]>) =>
    files.kind === "ready"
      ? files.files.map((file) => [file.diff.name, file.added, file.removed])
      : files.kind;

  test("an ended Turn's diff loads with its cached summary", async () => {
    const shown = ended(1, "c-1");
    const summary = summaryOf(shown);
    const host = diffHost(summary);
    const pane = open({ live: host.live, turn: shown });

    expect(pane.files()).toEqual({ kind: "loading" });
    host.answer("t-1", patchOf("serve.ts", "added"));
    await pane.settle();

    expect(paths(pane.files())).toEqual([["serve.ts", 1, 0]]);
    expect(pane.files()).toMatchObject({ summary });
  });

  test("a diff git refuses says why and keeps the summary", async () => {
    const shown = ended(1, "c-1");
    const summary = summaryOf(shown);
    const host = diffHost(summary);
    const pane = open({ live: host.live, turn: shown });

    host.answer("t-1", null);
    await pane.settle();

    expect(pane.files()).toEqual({ kind: "failed", message: "git exited 128", summary });
  });

  test("a diff that arrives after the focus moved never shows under the new Turn", async () => {
    const host = diffHost();
    const pane = open({ live: host.live, turn: ended(1, "c-1") });

    pane.show({ turn: ended(2, "c-2") });
    host.answer("t-2", patchOf("second.ts", "two"));
    await pane.settle();
    host.answer("t-1", patchOf("first.ts", "one"));
    await pane.settle();

    expect(paths(pane.files())).toEqual([["second.ts", 1, 0]]);
  });

  test("a moved checkpoint reads the diff again; the same Turn re-read doesn't", async () => {
    const host = diffHost();
    const pane = open({ live: host.live, turn: ended(1, "c-1") });

    host.answer("t-1", patchOf("before.ts", "one"));
    await pane.settle();
    pane.show({ turn: ended(1, "c-1") });
    expect(host.asked).toEqual(["t-1"]);
    expect(paths(pane.files())).toEqual([["before.ts", 1, 0]]);

    pane.show({ turn: ended(1, "c-2") });
    expect(paths(pane.files())).toBe("loading");
    host.answer("t-1", patchOf("after.ts", "two"));
    await pane.settle();

    expect(host.asked).toEqual(["t-1", "t-1"]);
    expect(paths(pane.files())).toEqual([["after.ts", 1, 0]]);
  });

  test("a working Turn asks for nothing until it ends", () => {
    const host = diffHost();

    const working = turn(1, { status: "working", endedAt: null });
    const pane = open({ live: host.live, turn: working });

    expect([paths(pane.files()), host.asked]).toEqual(["working", []]);
    pane.show({ turn: ended(1, "c-1") });

    expect([paths(pane.files()), host.asked]).toEqual(["loading", ["t-1"]]);
  });

  test("with the Host away it says so, and reads once the Host is back", async () => {
    const host = diffHost();
    const pane = open({ live: null, turn: ended(1, "c-1") });

    expect([paths(pane.files()), host.asked]).toEqual(["away", []]);
    pane.show({ live: host.live });
    host.answer("t-1", patchOf("serve.ts", "added"));
    await pane.settle();

    expect(paths(pane.files())).toEqual([["serve.ts", 1, 0]]);
  });
});
