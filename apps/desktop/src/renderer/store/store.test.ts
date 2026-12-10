import { describe, expect, test } from "bun:test";
import { DomainEvent, HostStreamItem, SessionStreamItem, SessionSummary } from "@polaris/protocol";
import type { CachedHost, HostView } from "../../shared/api.ts";
import { envelope, seq, session, sessionId, turnWith, workspace } from "./fixtures.testing.ts";
import { emptyHostModel, type HostModel } from "./hostModel.ts";
import { cacheWrites, initialState, reduceUpdates, sessionKey } from "./store.ts";

const host: HostView = {
  key: "local",
  label: "This Mac",
  colour: null,
  alias: null,
  kind: "local",
  proofHarness: true,
  status: {
    state: "connected",
    failure: null,
    attempt: 0,
    since: 0,
    nextAttemptAt: null,
    host: null,
    capabilities: [],
    epoch: 1,
    latencyMs: null,
    lastSeenAt: null,
  },
};

describe("store updates", () => {
  test("a Turn ending makes a session Unseen only on a Host that announced session.unseen", () => {
    const endedAt = "2026-12-08T10:00:00.000Z";

    const unseenOn = (capabilities: HostView["status"]["capabilities"]) =>
      reduceUpdates(initialState, [
        { kind: "hosts", hosts: [{ ...host, status: { ...host.status, capabilities } }] },
        {
          kind: "host",
          hostKey: host.key,
          item: HostStreamItem.cases.Snapshot.make({
            sequence: seq(1),
            workspaces: [workspace],
            worktrees: [],
            sessions: [
              new SessionSummary({
                session,
                pendingApprovals: [],
                lastTurnPreview: null,
                subagents: [],
              }),
            ],
          }),
        },
        {
          kind: "host",
          hostKey: host.key,
          item: HostStreamItem.cases.Event.make({
            envelope: envelope(
              2,
              DomainEvent.cases.TurnEnded.make({ turn: turnWith({ status: "completed", endedAt }) })
            ),
          }),
        },
      ]).hostModels[host.key]?.sessions.get(sessionId)?.unseenSince;

    expect(unseenOn(["session.unseen"])).toBe(endedAt);
    expect(unseenOn([])).toBeNull();
  });

  test("Hosts shared with you stay out of your Hosts, and their feeds still fold", () => {
    const shared: HostView = { ...host, key: "shared:abc", label: "Lucas's Mac", shared: true };

    const state = reduceUpdates(initialState, [
      { kind: "hosts", hosts: [host, shared] },
      {
        kind: "host",
        hostKey: shared.key,
        item: HostStreamItem.cases.Snapshot.make({
          sequence: seq(1),
          workspaces: [],
          worktrees: [],
          sessions: [],
        }),
      },
    ]);

    expect(state.hosts.map((h) => h.key)).toEqual(["local"]);
    expect(state.sharedHosts.map((h) => h.key)).toEqual(["shared:abc"]);
    expect(state.hostModels[shared.key]?.sequence).toBe(seq(1));

    const after = reduceUpdates(state, [{ kind: "hosts", hosts: [host] }]);

    expect(after.sharedHosts).toEqual([]);
  });

  test("one frame's updates fold per Host and per session, and keep untouched slices", () => {
    const key = sessionKey("local", sessionId);

    const state = reduceUpdates(initialState, [
      { kind: "hosts", hosts: [host] },
      {
        kind: "host",
        hostKey: "local",
        item: HostStreamItem.cases.Snapshot.make({
          sequence: seq(1),
          workspaces: [workspace],
          worktrees: [],
          sessions: [],
        }),
      },
      {
        kind: "session",
        key,
        item: SessionStreamItem.cases.Snapshot.make({
          sequence: seq(1),
          session,
          turns: [],
          pendingApprovals: [],
        }),
      },
      {
        kind: "host",
        hostKey: "local",
        item: HostStreamItem.cases.Event.make({
          envelope: envelope(2, DomainEvent.cases.SessionCreated.make({ session })),
        }),
      },
    ]);

    expect(state.hosts).toEqual([host]);
    expect(state.hostModels.local?.sequence).toBe(seq(2));
    expect(state.hostModels.local?.sessions.size).toBe(1);
    expect(state.sessions[key]?.session?.id).toBe(sessionId);
    expect(initialState.hostModels).toEqual({});
    expect(initialState.sessions).toEqual({});

    const next = reduceUpdates(state, [{ kind: "hosts", hosts: [] }]);

    expect(next.hostModels.local).toBe(state.hostModels.local);
    expect(next.sessions[key]).toBe(state.sessions[key]);
  });

  test("an empty Host list counts as listed only once main has sent it", () => {
    expect(reduceUpdates(initialState, []).hostsListed).toBe(false);
    expect(reduceUpdates(initialState, [{ kind: "hosts", hosts: [] }]).hostsListed).toBe(true);
  });
});

describe("cache writes", () => {
  const synced = (sequence: number): HostModel => ({
    ...emptyHostModel,
    synchronized: true,
    sequence: seq(sequence),
  });

  const writer = (delayMs: number) => {
    const models = new Map<string, HostModel>();
    const puts: Array<string> = [];

    const writes = cacheWrites({
      model: (hostKey) => models.get(hostKey) ?? emptyHostModel,
      put: async (host: CachedHost) => {
        await Bun.sleep(1);
        puts.push(`${host.hostKey}@${host.sequence}`);
      },
      delayMs,
    });

    const change = (hostKey: string, sequence: number) => {
      models.set(hostKey, synced(sequence));
      writes.changed(hostKey);
    };

    return { writes, puts, change };
  };

  test("a busy Host is put once per delay, with its latest model", async () => {
    const { puts, change } = writer(40);
    const start = performance.now();

    for (let sequence = 1; sequence <= 10; sequence++) change("local", sequence);

    while (puts.length === 0) await Bun.sleep(5);

    expect(performance.now() - start).toBeGreaterThanOrEqual(35);
    expect(puts).toEqual(["local@10"]);
  });

  test("a flush puts the waiting Hosts at once and resolves after main has them", async () => {
    const { writes, puts, change } = writer(60_000);

    change("local", 2);
    change("studio", 5);
    await writes.flush();
    expect(puts.toSorted()).toEqual(["local@2", "studio@5"]);

    await writes.flush();
    expect(puts).toHaveLength(2);
  });
});

describe("a session feed's epochs", () => {
  const key = sessionKey("local", sessionId);
  const away = { ...host, status: { ...host.status, state: "reconnecting" as const } };

  const synchronizedState = () =>
    reduceUpdates(initialState, [
      { kind: "hosts", hosts: [host] },
      {
        kind: "session",
        key,
        item: SessionStreamItem.cases.Snapshot.make({
          sequence: seq(1),
          session,
          turns: [],
          pendingApprovals: [],
        }),
      },
      {
        kind: "session",
        key,
        item: SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) }),
      },
    ]);

  test("its Host leaving connected makes it catch up again, keeping what it showed", () => {
    const live = synchronizedState();

    expect(live.sessions[key]?.synchronized).toBe(true);
    const left = reduceUpdates(live, [{ kind: "hosts", hosts: [away] }]);

    expect(left.sessions[key]?.synchronized).toBe(false);
    expect(left.sessions[key]?.session?.id).toBe(sessionId);
    expect(left.sessions[key]?.feedEpoch).toBe(1);

    const back = reduceUpdates(left, [{ kind: "hosts", hosts: [host] }]);

    expect(back.sessions[key]?.synchronized).toBe(false);

    const caught = reduceUpdates(back, [
      {
        kind: "session",
        key,
        item: SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) }),
      },
    ]);

    expect(caught.sessions[key]?.synchronized).toBe(true);
  });

  test("a Synchronized before the Host leaves in the same frame doesn't survive it", () => {
    const live = synchronizedState();

    const state = reduceUpdates(live, [
      {
        kind: "session",
        key,
        item: SessionStreamItem.cases.Synchronized.make({ sequence: seq(1) }),
      },
      { kind: "hosts", hosts: [away] },
    ]);

    expect(state.sessions[key]?.synchronized).toBe(false);
  });

  test("its feed reopening starts a new epoch that waits for its own Synchronized", () => {
    const reopened = reduceUpdates(synchronizedState(), [{ kind: "session-open", key }]);

    expect(reopened.sessions[key]?.synchronized).toBe(false);
    expect(reopened.sessions[key]?.feedEpoch).toBe(1);
  });
});
