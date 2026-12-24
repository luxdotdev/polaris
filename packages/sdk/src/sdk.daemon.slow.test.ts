/**
 * The SDK against the real Daemon over its socket (ENG-403): an Extension
 * paired by a token-less Client sees its Host, starts a session, answers its
 * approval and sends a Turn; a narrower Grant is refused with the Grant it
 * lacks; a revoked token can't connect; a feed survives a Daemon restart.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Cause, Effect, Exit, Option, Scope } from "effect";
import { connectPairing } from "./connection.ts";
import { launchDaemon, type TestDaemon } from "./daemon.testing.ts";
import {
  CommandRejected,
  createPolaris,
  ExtensionTokenRejected,
  type HostView,
  HostUnreachable,
  NotGranted,
  openPolaris,
  openTransport,
  parsePairing,
  type PolarisClient,
  type SessionView,
  type Transcript,
  VoiceError,
} from "./index.ts";

let daemon: TestDaemon;

const opened: Array<PolarisClient> = [];

const savedPolarisHome = process.env.POLARIS_HOME;

beforeAll(async () => {
  daemon = await launchDaemon();
  // Local pairings open `$POLARIS_HOME/daemon.sock`.
  process.env.POLARIS_HOME = daemon.home;
}, 60_000);

afterAll(async () => {
  await Promise.all(opened.map((client) => client.close()));
  await daemon?.stop();

  if (savedPolarisHome === undefined) delete process.env.POLARIS_HOME;
  else process.env.POLARIS_HOME = savedPolarisHome;
});

const client = async (pairing: string) => {
  const polaris = await createPolaris({ pairings: [pairing], clientName: "sdk-tests" });

  opened.push(polaris);

  return polaris;
};

/** The first item of `feed` that satisfies `done`; fails after `ms`. */
const until = async <A>(feed: AsyncIterable<A>, done: (item: A) => boolean, ms = 50_000) => {
  const iterator = feed[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void iterator.return?.();
      reject(new Error("timed out waiting for the feed"));
    }, ms);
  });

  const first = (async () => {
    try {
      while (true) {
        const next = await iterator.next();

        if (next.done) throw new Error("the feed ended");

        if (done(next.value)) return next.value;
      }
    } finally {
      await iterator.return?.();
    }
  })();

  try {
    return await Promise.race([first, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/** The `Expected` error `promise` rejected with; fails the test on anything else. */
const rejection = async <Expected>(
  promise: Promise<unknown>,
  expected: abstract new (...args: never) => Expected
): Promise<Expected> => {
  const outcome = await promise.then(
    () => null,
    (error: Error) => error
  );

  if (!(outcome instanceof expected))
    throw new Error(`expected ${expected.name}, got ${String(outcome)}`);

  return outcome;
};

/** A bench Harness Turn: one item, behind an approval, no pacing. */
const APPROVAL_PROMPT = 'bench:{"items":1,"approvalEvery":1,"deltaIntervalMs":0}';

describe.each(["socket", "gateway"] as const)(
  "an Extension with every Grant, over the %s",
  (via) => {
    let polaris: PolarisClient;
    let pairing: string;
    let workspaceId: string;

    beforeAll(async () => {
      workspaceId = await daemon.registerWorkspace();
      pairing = await daemon.pair("Full", ["read", "approve", "turn", "start"], via);
      polaris = await client(pairing);
    }, 60_000);

    test("sees the Host's Workspaces", async () => {
      const view = await until(polaris.subscribeHost(daemon.hostId), (v) =>
        v.workspaces.some((w) => w.id === workspaceId)
      );

      expect(view.connected).toBe(true);
      expect(polaris.hosts.map((host) => host.hostId)).toEqual([daemon.hostId]);
    }, 60_000);

    test("starts a session, answers its approval and sends a Turn", async () => {
      const sessionId = await polaris.startSession(daemon.hostId, {
        workspaceId,
        harness: "claude",
        prompt: APPROVAL_PROMPT,
      });

      const waiting = await until(polaris.subscribeHost(daemon.hostId), (v: HostView) =>
        v.approvals.some((a) => a.sessionId === sessionId)
      );

      const approval = waiting.approvals.find((a) => a.sessionId === sessionId);

      if (approval === undefined) throw new Error("no approval");
      await polaris.respondToApproval(daemon.hostId, sessionId, approval.id, { kind: "allow" });

      const first = await until(
        polaris.subscribeSession(daemon.hostId, sessionId),
        (v: SessionView) =>
          v.session.state === "idle" &&
          v.turns[0]?.items.length === 1 &&
          v.pendingApprovals.length === 0
      );

      expect(first.turns.map((t) => t.turn.prompt)).toEqual([APPROVAL_PROMPT]);

      const commandId = `resend-${via}`;

      await polaris.sendTurn(daemon.hostId, sessionId, "and again", { commandId });

      await until(
        polaris.subscribeSession(daemon.hostId, sessionId),
        (v: SessionView) => v.turns.length === 2 && v.session.state === "idle"
      );

      // A resend after a lost reply carries the same commandId: the Host applies it once.
      await polaris.sendTurn(daemon.hostId, sessionId, "and again", { commandId });
      await polaris.sendTurn(daemon.hostId, sessionId, "and once more");

      const third = await until(
        polaris.subscribeSession(daemon.hostId, sessionId),
        (v: SessionView) => v.turns.length >= 3 && v.session.state === "idle"
      );

      expect(third.turns.map((t) => t.turn.prompt)).toEqual([
        APPROVAL_PROMPT,
        "and again",
        "and once more",
      ]);
    }, 60_000);

    test("one sendTurn Effect run twice without a commandId sends two Turns", async () => {
      const sessionId = await polaris.startSession(daemon.hostId, {
        workspaceId,
        harness: "claude",
        prompt: "hello",
      });

      const idle = (count: number) =>
        until(
          polaris.subscribeSession(daemon.hostId, sessionId),
          (v: SessionView) => v.turns.length === count && v.session.state === "idle"
        );

      await idle(1);

      await Effect.runPromise(
        Effect.scoped(
          Effect.flatMap(openPolaris({ pairings: [pairing], clientName: "sdk-tests" }), (p) => {
            const send = p.sendTurn(daemon.hostId, sessionId, "same effect");

            return Effect.andThen(
              send,
              Effect.promise(() => idle(2))
            ).pipe(Effect.andThen(send));
          })
        )
      );

      const view = await idle(3);

      expect(view.turns.map((t) => t.turn.prompt)).toEqual(["hello", "same effect", "same effect"]);
    }, 60_000);

    test("Stop on an earlier Turn is refused; on the Turn the feed shows, it stops it (ENG-1760)", async () => {
      const sessionId = await polaris.startSession(daemon.hostId, {
        workspaceId,
        harness: "claude",
        prompt: "hello",
      });

      const shown = async (state: string) => {
        const view = await until(polaris.subscribeHost(daemon.hostId), (v: HostView) =>
          v.sessions.some((e) => e.session.id === sessionId && e.session.state === state)
        );

        return view.sessions.find((e) => e.session.id === sessionId)?.latestTurnId;
      };

      const earlier = await shown("idle");
      await polaris.sendTurn(daemon.hostId, sessionId, APPROVAL_PROMPT);
      // A fresh feed: the Turn comes from its Snapshot, as it does in Raycast.
      const current = await shown("needs-you");

      if (earlier === undefined || current === undefined) throw new Error("no Turn in the feed");

      const refused = await rejection(
        polaris.interrupt(daemon.hostId, sessionId, { turnId: earlier }),
        CommandRejected
      );

      expect(refused.reason).toContain("no longer in flight");
      await polaris.interrupt(daemon.hostId, sessionId, { turnId: current });

      const stopped = await until(
        polaris.subscribeSession(daemon.hostId, sessionId),
        (v: SessionView) => v.turns.at(-1)?.turn.status !== "working"
      );

      expect(stopped.turns.map((t) => t.turn.status)).toEqual(["completed", "interrupted"]);
    }, 60_000);

    test("starts a session in plan mode and sees it planning, not supervised", async () => {
      const sessionId = await polaris.startSession(daemon.hostId, {
        workspaceId,
        harness: "claude",
        prompt: "plan it",
        permissionMode: "plan",
      });

      const view = await until(polaris.subscribeHost(daemon.hostId), (v: HostView) =>
        v.sessions.some((entry) => entry.session.id === sessionId)
      );

      expect(view.capabilities).toContain("session.plan-mode");
      expect(view.sessions.find((e) => e.session.id === sessionId)?.session.permissionMode).toBe(
        "plan"
      );
    }, 60_000);
  }
);

describe("an Extension with read only", () => {
  test("is refused a Turn with the Grant it lacks, through both APIs", async () => {
    const pairing = await daemon.pair("Reader", ["read"]);
    const polaris = await client(pairing);
    const sessionId = "any-session";
    const refusal = await rejection(polaris.sendTurn(daemon.hostId, sessionId, "hi"), NotGranted);

    expect(refusal.needed).toBe("turn");

    const viaEffect = await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(openPolaris({ pairings: [pairing], clientName: "sdk-tests" }), (p) =>
          p.interrupt(daemon.hostId, sessionId).pipe(
            Effect.as(null),
            Effect.catchTag("NotGranted", (error) => Effect.succeed(error.needed))
          )
        )
      )
    );

    expect(viaEffect).toBe("turn");
  }, 60_000);
});

test("an Extension asking an Aside is refused with a typed error, never a defect", async () => {
  const pairing = await daemon.pair("Asker", ["read", "turn", "approve"]);

  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const live = yield* connectPairing(parsePairing(pairing), {
        clientName: "sdk-tests",
        clientVersion: "0",
        openTransport,
      });

      const asked = yield* live.client["aside.ask"]({
        sessionId: SessionId.make("any-session"),
        question: "What is it doing?",
      }).pipe(Effect.exit);

      yield* Scope.close(live.scope, Exit.void);

      return asked;
    })
  );

  // Asides are the owner's (ADR 0125): the refusal names the access an Extension can't hold.
  const failure = Exit.isFailure(outcome) ? Cause.findErrorOption(outcome.cause) : Option.none();

  expect(Option.getOrNull(failure)).toBeInstanceOf(NotGranted);
  expect(Option.getOrNull(failure)).toMatchObject({ what: "aside.ask" });
}, 60_000);

test("a revoked pairing can't connect", async () => {
  const pairing = await daemon.pair("Revoked", ["read"]);

  await daemon.revoke(pairing);
  const polaris = await client(pairing);
  const error = await rejection(polaris.connect(daemon.hostId), ExtensionTokenRejected);

  expect(error.reason).toBe("revoked");
}, 60_000);

test("a Host feed reconnects after the Daemon restarts and keeps applying events", async () => {
  const polaris = await client(await daemon.pair("Restarts", ["read"]));
  const views: Array<HostView> = [];
  const feed = polaris.subscribeHost(daemon.hostId)[Symbol.asyncIterator]();

  const next = async () => {
    const result = await feed.next();

    if (result.done === true) throw new Error("the feed ended");
    views.push(result.value);

    return result.value;
  };

  await next();
  await daemon.restart();
  const workspaceId = await daemon.registerWorkspace();

  while (!views.at(-1)?.workspaces.some((w) => w.id === workspaceId)) await next();

  expect(views.some((v) => !v.connected)).toBe(true);
  expect(views.at(-1)?.connected).toBe(true);
  await feed.return?.();
}, 60_000);

test("closing the client ends an idle Host feed", async () => {
  const polaris = await client(await daemon.pair("Closes", ["read"]));
  const feed = polaris.subscribeHost(daemon.hostId)[Symbol.asyncIterator]();

  await feed.next();
  const pending = feed.next();

  await polaris.close();
  expect(await pending).toMatchObject({ done: true });
}, 60_000);

test("a rejected pairing falls back to another pairing for the same Host", async () => {
  const revoked = await daemon.pair("Fallback revoked", ["read"], "gateway");
  const valid = await daemon.pair("Fallback valid", ["read"], "gateway");

  await daemon.revoke(revoked);
  const polaris = await createPolaris({ pairings: [revoked, valid], clientName: "fallback" });

  opened.push(polaris);
  const view = await until(polaris.subscribeHost(daemon.hostId), () => true);

  expect(view.connected).toBe(true);
  expect(polaris.hosts.map((host) => host.hostId)).toEqual([daemon.hostId]);
}, 60_000);

test("multiple Hosts keep their own Workspaces and a refused Host stays separate", async () => {
  const other = await launchDaemon();
  let polaris: PolarisClient | undefined;

  try {
    const localWorkspace = await daemon.registerWorkspace();
    const otherWorkspace = await other.registerWorkspace();
    const local = await daemon.pair("Local merged", ["read"], "gateway");
    const remote = await other.pair("Other merged", ["read"], "gateway");

    polaris = await createPolaris({
      pairings: [local, remote, { ...parsePairing(local), hostId: "wrong-host" }],
      clientName: "multi-host",
    });

    const viewOf = (views: ReadonlyArray<HostView>, hostId: string) =>
      views.find((view) => view.hostId === hostId);

    // Retryable HostUnreachable views reconnect; only a non-retryable error or the workspace settles.
    const settled = (views: ReadonlyArray<HostView>, hostId: string, workspace: string) => {
      const view = viewOf(views, hostId);
      const fatal = view?.error != null && !(view.error instanceof HostUnreachable);

      return fatal || view?.workspaces.some((w) => w.id === workspace) === true;
    };

    const views = await until(
      polaris.subscribeHosts(),
      (views) =>
        viewOf(views, "wrong-host")?.error instanceof HostUnreachable &&
        settled(views, daemon.hostId, localWorkspace) &&
        settled(views, other.hostId, otherWorkspace)
    );

    const workspacesOf = (hostId: string) =>
      viewOf(views, hostId)?.workspaces.map((w) => String(w.id));

    expect(viewOf(views, daemon.hostId)?.error?.message ?? null).toBeNull();
    expect(viewOf(views, other.hostId)?.error?.message ?? null).toBeNull();
    expect(workspacesOf(daemon.hostId)).toContain(localWorkspace);
    expect(workspacesOf(daemon.hostId)).not.toContain(otherWorkspace);
    expect(workspacesOf(other.hostId)).toEqual([otherWorkspace]);
    expect(views.find((view) => view.hostId === "wrong-host")).toMatchObject({
      connected: false,
      workspaces: [],
      sessions: [],
    });
    expect(views.find((view) => view.hostId === "wrong-host")?.error).toBeInstanceOf(
      HostUnreachable
    );
  } finally {
    await polaris?.close();
    await other.stop();
  }
}, 60_000);

describe("transcribe", () => {
  /** Half a second of silence, in the 16 kHz s16le mono PCM `transcribe` takes. */
  async function* silence() {
    for (let chunk = 0; chunk < 5; chunk++) yield new Uint8Array(3200);
  }

  const collect = async (feed: AsyncIterable<Transcript>) => {
    const seen: Array<Transcript> = [];

    for await (const transcript of feed) seen.push(transcript);

    return seen;
  };

  test("reaches the Host's voice relay over the gateway, which says no key is set", async () => {
    const polaris = await client(await daemon.pair("Voice", ["voice"], "gateway"));

    const error = await rejection(
      collect(polaris.transcribe(daemon.hostId, silence())),
      VoiceError
    );

    expect(error.reason).toBe("no-key");
  }, 60_000);

  test("without the voice Grant is refused with the Grant it lacks", async () => {
    const polaris = await client(await daemon.pair("No voice", ["read"], "gateway"));

    const error = await rejection(
      collect(polaris.transcribe(daemon.hostId, silence())),
      NotGranted
    );

    expect(error.needed).toBe("voice");
  }, 60_000);
});
