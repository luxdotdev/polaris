import { describe, expect, test } from "bun:test";
import {
  AgentSession,
  DeveloperMode,
  decodeWebAppInit,
  BlobId,
  Command,
  CommandId,
  GitDiffSpec,
  HostStreamItem,
  PROTOCOL_VERSION,
  Sequence,
  SessionId,
  SessionStreamItem,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Option, Predicate, Schema, Stream } from "effect";
import type { AppEvent, HostView as DesktopHostView } from "../../../desktop/src/shared/api.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import { createHostSource, createRelayBridge } from "./index.ts";
import {
  encodeChunk,
  encodeOk,
  encodeRefusal,
  FakeRelayHost,
  type HostRequest,
  waitFor,
} from "./fakeHost.testing.ts";

const decodeStagePayload = Schema.decodeUnknownSync(Schema.Struct({ blobId: BlobId }));

const decodeHelloPayload = Schema.decodeUnknownSync(
  Schema.Struct({
    accountStatement: Schema.optional(Schema.String),
    capabilities: Schema.Array(Schema.String),
  })
);

const decodeSubscribeHostPayload = Schema.decodeUnknownSync(
  Schema.Struct({ afterSequence: Schema.NullOr(Schema.Int) })
);

const encodeHostItem = Schema.encodeSync(Schema.toCodecJson(HostStreamItem));

const encodeSessionItem = Schema.encodeSync(Schema.toCodecJson(SessionStreamItem));

const setupBridge = async (options: {
  readonly directoryId?: string;
  readonly protocolVersion?: number;
  readonly omitWebAccess?: boolean;
  readonly statement?: () => Promise<string | null>;
  readonly onRequest?: (req: HostRequest) => Promise<void> | void;
}) => {
  const fakeHost = new FakeRelayHost({
    hostId: "host-alpha",
    label: "Alpha Studio",
    protocolVersion: options.protocolVersion,
    omitWebAccess: options.omitWebAccess ?? false,
    onRequest: options.onRequest,
  });

  const listed = await fakeHost.descriptor();

  const descriptor = options.directoryId
    ? { ...listed, hostId: options.directoryId, key: options.directoryId }
    : listed;

  const baseCreds = createFakeCredentials(
    options.statement === undefined ? {} : { statement: options.statement }
  );

  const hosts = createHostSource([descriptor]);

  const bridge = createRelayBridge({
    credentials: {
      ...baseCreds,
      createSocket: () => fakeHost,
    },
    hosts,
    storage: null,
    policy: { initialDelayMs: 25, maxDelayMs: 100 },
  });

  return { fakeHost, descriptor, hosts, bridge };
};

describe("Web App Relay bridge over real relay session code", () => {
  test("connects over encrypted Noise handshake, sends statement, and forwards RPCs + blobs", async () => {
    const stagedBlobs: Array<Uint8Array> = [];

    const { fakeHost, descriptor, bridge } = await setupBridge({
      statement: async () => "jwt.passkey.statement",
      onRequest: async ({ id, tag, payload, wire }) => {
        if (tag === "git.diff") {
          const patch = new TextEncoder().encode("diff --git a/a.ts b/a.ts\n+const x = 1;\n");
          const blobId = await Effect.runPromise(wire.offerBlob(Stream.make(patch)));

          await Effect.runPromise(
            wire.sendJson(
              encodeOk(id, {
                blobId,
                size: patch.byteLength,
                files: 1,
                fileIndex: [
                  {
                    path: "a.ts",
                    oldPath: null,
                    status: "modified",
                    offset: 0,
                    length: patch.byteLength,
                    additions: 1,
                    deletions: 0,
                    binary: false,
                    generated: false,
                  },
                ],
              })
            )
          );

          return;
        }

        if (tag === "attachments.stage") {
          const { blobId } = decodeStagePayload(payload);
          const received = await Effect.runPromise(wire.takeBlob(blobId));

          stagedBlobs.push(received);
          await Effect.runPromise(
            wire.sendJson(
              encodeOk(id, {
                id: "att-1",
                name: "note.txt",
                mimeType: "text/plain",
                size: received.byteLength,
                hostPath: "/Users/dev/.polaris/staged/note.txt",
              })
            )
          );

          return;
        }

        if (tag === "dispatch") {
          await Effect.runPromise(wire.sendJson(encodeOk(id, { sequence: 42 })));
        }
      },
    });

    try {
      const seenHosts: Array<ReadonlyArray<DesktopHostView>> = [];

      const unsubHosts = bridge.subscribe(
        "hosts",
        {},
        { items: (items) => seenHosts.push(...items) }
      );

      await waitFor(() =>
        bridge.hostViews().some((h) => h.key === descriptor.key && h.status.state === "connected")
      );

      expect(fakeHost.handshakes).toHaveLength(1);
      const helloReq = fakeHost.recordedRequests.find((r) => r.tag === "hello");

      const hello = decodeHelloPayload(helloReq?.payload);
      expect(hello.accountStatement).toBeUndefined();
      expect(hello.capabilities).toContain("actor.linked-device");
      expect(hello.capabilities).toContain("actor.teammate");
      expect(hello.capabilities).toContain("actor.remote-agent");
      expect(hello.capabilities).toContain("schedules");
      expect(
        Option.getOrThrow(decodeWebAppInit(fakeHost.inits[0]?.payload ?? new Uint8Array()))
          .statement
      ).toBe("jwt.passkey.statement");

      const diff = await bridge.request("git.diff", {
        hostKey: descriptor.key,
        cwd: "/Users/dev/repo",
        spec: GitDiffSpec.cases.WorkingTree.make({ base: null }),
      });

      expect(diff.ok).toBe(true);

      if (diff.ok) {
        expect(diff.value.files).toBe(1);
        expect(new TextDecoder().decode(diff.value.bytes)).toContain("+const x = 1;");
      }

      const payloadBytes = new TextEncoder().encode("hello attachment");

      const staged = await bridge.request("attachments.stage", {
        hostKey: descriptor.key,
        sessionId: null,
        workspaceId: WorkspaceId.make("ws-1"),
        name: "note.txt",
        mimeType: "text/plain",
        bytes: payloadBytes,
      });

      expect(staged.ok).toBe(true);
      expect(stagedBlobs).toHaveLength(1);
      expect(new TextDecoder().decode(stagedBlobs[0])).toBe("hello attachment");

      const ack = await bridge.request("dispatch", {
        hostKey: descriptor.key,
        commandId: CommandId.make("cmd-1"),
        command: Command.cases.ArchiveSession.make({
          sessionId: SessionId.make("s-1"),
          deleteMergedBranch: false,
        }),
      });

      expect(ack).toEqual({
        ok: true,
        value: { sequence: Sequence.make(42) },
      });

      unsubHosts();
      expect(seenHosts.at(-1)?.[0]?.kind).toBe("relay");
    } finally {
      await bridge.close();
      await fakeHost.close();
    }
  });

  test("resumes host feed with afterSequence across a simulated relay drop", async () => {
    const afterSequences: Array<number | null> = [];

    const { fakeHost, descriptor, bridge } = await setupBridge({
      onRequest: async ({ id, tag, payload, wire }) => {
        if (tag !== "subscribeHost") return;
        const after = decodeSubscribeHostPayload(payload).afterSequence;

        afterSequences.push(after);

        if (after === null) {
          await Effect.runPromise(
            wire.sendJson(
              encodeChunk(id, [
                encodeHostItem(
                  HostStreamItem.cases.Snapshot.make({
                    sequence: Sequence.make(5),
                    workspaces: [],
                    worktrees: [],
                    sessions: [],
                    reviewCheckouts: [],
                  })
                ),
                encodeHostItem(
                  HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(5) })
                ),
              ])
            )
          );
        } else {
          await Effect.runPromise(
            wire.sendJson(
              encodeChunk(id, [
                encodeHostItem(
                  HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(after) })
                ),
              ])
            )
          );
        }
      },
    });

    try {
      const received: Array<string> = [];

      const unsub = bridge.subscribe(
        "host",
        { hostKey: descriptor.key },
        { items: (items) => received.push(...items.map((i) => i._tag)) }
      );

      await waitFor(() => received.includes("Synchronized"));
      expect(afterSequences).toEqual([null]);

      // Drop the relay session: Connection State reconnects and openHostFeed resumes from sequence 5.
      fakeHost.dropConnection("network switched");
      await waitFor(() => afterSequences.length === 2);

      expect(afterSequences).toEqual([null, 5]);
      expect(fakeHost.handshakes.length).toBeGreaterThanOrEqual(2);
      unsub();
    } finally {
      await bridge.close();
      await fakeHost.close();
    }
  });

  test("streams session Snapshot, Synchronized and live Delta over the relay session", async () => {
    const sessionId = SessionId.make("sess-relay-1");

    const { fakeHost, descriptor, bridge } = await setupBridge({
      onRequest: async ({ id, tag, wire }) => {
        if (tag !== "subscribeSession") return;

        await Effect.runPromise(
          wire.sendJson(
            encodeChunk(id, [
              encodeSessionItem(
                SessionStreamItem.cases.Snapshot.make({
                  sequence: Sequence.make(9),
                  session: new AgentSession({
                    id: sessionId,
                    workspaceId: WorkspaceId.make("ws-1"),
                    harness: "claude",
                    title: "Relay session",
                    cwd: "/Users/dev/repo",
                    worktreeId: null,
                    state: "working",
                    backgroundTasks: [],
                    backgroundChangedAt: null,
                    permissionMode: "supervised",
                    model: null,
                    effort: null,
                    serviceTier: null,
                    celestial: null,
                    parentSessionId: null,
                    forkedFromTurnId: null,
                    harnessCursor: null,
                    turnCount: 1,
                    currentUserTurn: null,
                    lastReplyPreview: null,
                    contextUsage: null,
                    lastCompaction: null,
                    suggestedReply: null,
                    worktreeSetup: null,
                    lastError: null,
                    acceptedThroughIndex: null,
                    acceptedThroughUserTurn: null,
                    pullRequest: null,
                    origin: null,
                    reviewSubject: null,
                    worker: null,
                    pinnedAt: null,
                    limitResetsAt: null,
                    createdAt: "2026-12-16T10:00:00.000Z",
                    updatedAt: "2026-12-16T10:00:00.000Z",
                  }),
                  turns: [],
                  pendingApprovals: [],
                  comments: [],
                  queuedTurns: [],
                  asides: [],
                })
              ),
              encodeSessionItem(
                SessionStreamItem.cases.Synchronized.make({ sequence: Sequence.make(9) })
              ),
              encodeSessionItem(
                SessionStreamItem.cases.Delta.make({
                  turnId: TurnId.make("t-1"),
                  itemId: "item-1",
                  field: "text",
                  text: "streaming reply",
                  subagentId: null,
                })
              ),
            ])
          )
        );
      },
    });

    try {
      const items: Array<{ readonly kind: string; readonly text?: string }> = [];
      let ended: unknown = undefined;

      const unsub = bridge.subscribe(
        "session",
        { hostKey: descriptor.key, sessionId, turnLimit: null },
        {
          items: (batch) =>
            items.push(
              ...batch.map((item) =>
                Predicate.isTagged(item, "Delta")
                  ? { kind: item._tag, text: item.text }
                  : { kind: item._tag }
              )
            ),
          end: (error) => {
            ended = error ?? "ended";
          },
        }
      );

      await waitFor(() => items.some((i) => i.kind === "Delta") || ended !== undefined);
      expect(ended).toBeUndefined();
      expect(items).toEqual([
        { kind: "Snapshot" },
        { kind: "Synchronized" },
        { kind: "Delta", text: "streaming reply" },
      ]);
      unsub();
    } finally {
      await bridge.close();
      await fakeHost.close();
    }
  });

  test.each([false, true])(
    "refuses a different host in hello (omitWebAccess=%s)",
    async (omitWebAccess) => {
      const { fakeHost, bridge } = await setupBridge({ directoryId: "host-beta", omitWebAccess });

      try {
        await waitFor(() =>
          bridge
            .hostViews()
            .some(
              ({ status }) => status.state === "connected" || status.state === "needs-attention"
            )
        );
        expect(bridge.hostViews()[0]?.status).toMatchObject({
          state: "needs-attention",
          host: null,
          capabilities: [],
          failure: { detail: "A different host answered this connection." },
        });
      } finally {
        await bridge.close();
        await fakeHost.close();
      }
    }
  );

  test.each([{ protocolVersion: PROTOCOL_VERSION - 1 }, { omitWebAccess: true }])(
    "unsupported hello transitions HostView to Needs Attention: %o",
    async (options) => {
      const { fakeHost, descriptor, bridge } = await setupBridge(options);

      try {
        await waitFor(() =>
          bridge
            .hostViews()
            .some((h) => h.key === descriptor.key && h.status.state === "needs-attention")
        );

        const view = bridge.hostViews().find((h) => h.key === descriptor.key);

        expect(view?.status.state).toBe("needs-attention");
        expect(view?.status.failure?.reason).toBe("protocol-mismatch");
        expect(view?.status.failure?.older).toBe("daemon");
        // Your hosts names the version the Host said, without offering anything on it.
        expect(view?.status.host?.daemonVersion).toBe("0.14.0");
        expect(view?.status.capabilities).toEqual([]);
      } finally {
        await bridge.close();
        await fakeHost.close();
      }
    }
  );

  test("handles browser-local settings and rejects main-only methods cleanly as Unsupported", async () => {
    const { fakeHost, bridge } = await setupBridge({});

    try {
      const events: Array<string> = [];
      const stopEvents = bridge.onAppEvent((e) => events.push(e.kind));

      const initial = await bridge.request("settings.get", {});

      expect(initial.ok).toBe(true);

      const theme = await bridge.request("settings.setTheme", { theme: "dark" });

      expect(theme).toEqual({ ok: true, value: null });
      expect(events).toContain("appearance");

      const badUrl = await bridge.request("shell.openExternal", { url: "javascript:alert(1)" });

      expect(badUrl.ok).toBe(false);

      const unsupportedBrowser = await bridge.request("browser.listTabs", {
        hostKey: "h",
        sessionId: SessionId.make("s"),
      });

      expect(unsupportedBrowser.ok).toBe(false);

      if (!unsupportedBrowser.ok) expect(unsupportedBrowser.error.code).toBe("Unsupported");

      const unsupportedDialog = await bridge.request("dialog.pickFolder", {});

      expect(unsupportedDialog.ok).toBe(false);

      if (!unsupportedDialog.ok) expect(unsupportedDialog.error.code).toBe("Unsupported");

      const endedCodes: Array<string> = [];

      bridge.subscribe(
        "machines",
        {},
        {
          items: () => {},
          end: (error) => {
            if (error !== null) endedCodes.push(error.code);
          },
        }
      );

      await waitFor(() => endedCodes.length > 0);
      expect(endedCodes).toEqual(["Unsupported"]);
      stopEvents();
    } finally {
      await bridge.close();
      await fakeHost.close();
    }
  });
});

describe("Relay Hosts the Desktop App reads in main (RWN)", () => {
  test("each Host's Developer Mode is watched, listed and sent as an AppEvent", async () => {
    const encodeMode = Schema.encodeSync(Schema.toCodecJson(DeveloperMode));

    const { fakeHost, descriptor, bridge } = await setupBridge({
      onRequest: async ({ id, tag, wire }) => {
        if (tag !== "developerMode.watch") return;
        await Effect.runPromise(
          wire.sendJson(
            encodeChunk(id, [
              encodeMode(
                DeveloperMode.make({
                  stored: true,
                  leases: 0,
                  fromSource: false,
                  effective: true,
                  polarisWorkspaceId: null,
                  polarisWorkspaceSource: null,
                })
              ),
            ])
          )
        );
      },
    });

    const events: Array<AppEvent> = [];
    const stop = bridge.onAppEvent((event) => events.push(event));

    try {
      await waitFor(() => events.some((e) => e.kind === "developer-mode"));
      const hosts = await bridge.request("developerMode.hosts", {});

      expect(hosts.ok && hosts.value[descriptor.key]?.effective).toBe(true);
      expect(events.find((e) => e.kind === "developer-mode")).toMatchObject({
        hostKey: descriptor.key,
        mode: { effective: true, stored: true },
      });
    } finally {
      stop();
      await bridge.close();
      await fakeHost.close();
    }
  });

  test("a Host refusal reaches requests and subscriptions as NotGranted without retrying", async () => {
    const { fakeHost, descriptor, bridge } = await setupBridge({
      onRequest: async ({ tag, id, wire }) => {
        await Effect.runPromise(wire.sendJson(encodeRefusal(id, tag)));
      },
    });

    try {
      await waitFor(() => bridge.hostViews()[0]?.status.state === "connected");

      const result = await bridge.request("harness.availability", {
        hostKey: descriptor.key,
        refresh: false,
      });

      expect(result).toEqual({
        ok: false,
        error: {
          code: "NotGranted",
          message: "harness.availability is not available in the Web App",
        },
      });

      const ended: string[] = [];
      bridge.subscribe(
        "continuity",
        { hostKey: descriptor.key },
        {
          items: () => {},
          end: (error) => ended.push(error?.code ?? "success"),
        }
      );
      await waitFor(() => ended.length > 0);
      expect(ended).toEqual(["NotGranted"]);
      expect(
        fakeHost.recordedRequests.filter(({ tag }) => tag === "harness.availability")
      ).toHaveLength(1);
    } finally {
      await bridge.close();
      await fakeHost.close();
    }
  });

  test("local-only RPCs and their IPC aliases stay off the wire even on a capable Host", async () => {
    const { fakeHost, descriptor, bridge } = await setupBridge({
      onRequest: async ({ id, tag, wire }) => {
        if (tag === "dispatch")
          await Effect.runPromise(wire.sendJson(encodeOk(id, { sequence: 42 })));
      },
    });

    const sent = () => fakeHost.recordedRequests.map(({ tag }) => tag);

    try {
      await waitFor(() => bridge.hostViews()[0]?.status.state === "connected");
      const caps = bridge.hostViews()[0]?.status.capabilities;
      expect(caps).toContain("harness.availability");
      expect(caps).toContain("constellation");

      for (const cap of ["files.read", "usage", "session.accept", "data"])
        expect(caps).not.toContain(cap);

      const hostKey = descriptor.key;

      for (const method of ["images.read", "files.listDir"] as const) {
        const result = await bridge.request(method, { hostKey, path: "/repo/logo.svg" });
        expect(result).toMatchObject({ ok: false, error: { code: "Unsupported" } });
      }

      for (const method of ["session.acceptPlan", "session.draftAccept"] as const) {
        const result = await bridge.request(method, {
          hostKey,
          sessionId: SessionId.make("s"),
          throughTurnId: TurnId.make("t"),
        });

        expect(result).toEqual({
          ok: false,
          error: { code: "Unsupported", message: `${method} is not available in the Web App` },
        });
      }

      const ended: string[] = [];

      for (const kind of ["harness.availability", "plan-limits", "usage"] as const) {
        bridge.subscribe(
          kind,
          { hostKey },
          {
            items: () => {},
            end: (error) => ended.push(error?.code ?? "success"),
          }
        );
      }

      await waitFor(() => ended.length === 3);
      expect(ended).toEqual(["Unsupported", "Unsupported", "Unsupported"]);
      // The bridge watches Developer Mode from its own fiber, some time after it connects.
      await waitFor(() => sent().includes("developerMode.watch"));

      // The Host reads in order: anything the calls above had sent arrives before this answer.
      const ack = await bridge.request("dispatch", {
        hostKey,
        commandId: CommandId.make("cmd-fence"),
        command: Command.cases.ArchiveSession.make({
          sessionId: SessionId.make("s"),
          deleteMergedBranch: false,
        }),
      });

      expect(ack.ok).toBe(true);
      expect(sent()).toEqual(["hello", "developerMode.watch", "dispatch"]);
    } finally {
      await bridge.close();
      await fakeHost.close();
    }
  });
});
