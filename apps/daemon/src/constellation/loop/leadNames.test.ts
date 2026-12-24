/** ENG-1640: an exit line names the other Constellation whose Lead dismissed a record. */
import { expect, test } from "bun:test";
import {
  Constellation,
  ConstellationId,
  ConstellationNotification,
  CountSource,
  DomainEvent,
  ExitCondition,
  Loop,
  LoopReading,
  LoopRound,
  NotificationItem,
  SessionId,
  Starter,
  VulnerabilityId,
  Workspace,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, AT, CID, dispatched, HOST, LEAD, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { graphData } from "../data.ts";
import { deliverDigest } from "../delivery/digest.ts";
import { session, world } from "../delivery/testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";

const OTHER = ConstellationId.make("c-other");

const OTHER_LEAD = SessionId.make("other-lead");

const until = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
  atMost: 0,
});

const reading = LoopReading.cases.Count.make({
  count: 0,
  breakdown: [],
  remaining: [],
  leadDismissed: [
    {
      id: VulnerabilityId.make("V-1"),
      severity: "high",
      reason: "false-positive",
      note: "Bound upstream.",
      reopened: false,
      by: OTHER,
    },
  ],
});

const exited = new Loop({
  taskId: A,
  until,
  cap: 3,
  round: 1,
  status: "exited",
  rounds: [
    new LoopRound({ round: 1, startedAt: AT, reading, met: true, checkedAt: AT, after: null }),
  ],
  endedBy: null,
  endedReason: null,
  handedUpAt: null,
  handedUpReason: null,
});

const started = (constellation: Constellation) =>
  DomainEvent.cases.ConstellationStarted.make({
    constellationId: constellation.id,
    revision: constellation.revision,
    constellation,
  });

/** CID's Loop exited over a record the Lead of "Billing audit" dismissed. */
const seeded = Effect.fnUntraced(function* (starter: Starter) {
  const { graph } = dispatched();

  yield* EventStore.use((store) =>
    store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: "/tmp",
              name: "test",
              isGitRepo: true,
              worktreeRoot: "/tmp/trees",
              hidden: false,
              registeredAt: AT,
            }),
          }),
          ...[LEAD, OTHER_LEAD].map((id) =>
            DomainEvent.cases.SessionCreated.make({
              session: session(id),
              starter: id === LEAD ? starter : Starter.cases.User.make({}),
            })
          ),
          started(
            new Constellation({
              ...graphData(graph),
              attempts: [],
              loops: [exited],
              pendingNotifications: [
                new ConstellationNotification({
                  id: "loop-exit",
                  queuedAt: AT,
                  item: NotificationItem.cases.Loop.make({
                    taskId: A,
                    round: 1,
                    outcome: "exited",
                  }),
                }),
              ],
            })
          ),
          started(
            new Constellation({
              ...graphData(graph),
              id: OTHER,
              name: "Billing audit",
              leadSessionId: OTHER_LEAD,
              attempts: [],
            })
          ),
        ]),
    })
  );
});

const reports = async (fenced: boolean) => {
  const w = world();
  let status = "";

  await w.run(
    Effect.gen(function* () {
      // A Lead a Remote Agent started may not receive text from a session that saw Shared Memory.
      yield* seeded(
        fenced
          ? Starter.cases.RemoteAgent.make({ clientId: "gateway", name: "Remote" })
          : Starter.cases.User.make({})
      );

      if (fenced) {
        const { memoryPrivacy } = yield* EventStore;
        memoryPrivacy.bindShares(Effect.succeed([]));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(OTHER_LEAD));
      }

      const graphs = yield* Constellations;
      status = (yield* graphs.status({ kind: "session", sessionId: LEAD }, CID, false)).summary;

      yield* deliverDigest(CID).pipe(Effect.provideService(ConstellationOwner, HOST));
    })
  );

  return { status, digest: w.prompts.join("\n") };
};

test("status and the Lead's update name the other Constellation, not its id", async () => {
  const { status, digest } = await reports(false);

  for (const text of [status, digest]) {
    expect(text).toContain('by the lead of "Billing audit"): "Bound upstream."');
    expect(text).not.toContain(OTHER);
  }
});

test("a name its author's Shared Memory fences stays out, and the id stands in", async () => {
  const { status, digest } = await reports(true);

  for (const text of [status, digest]) {
    expect(text).toContain('by the lead of "Constellation c-other"): "Bound upstream."');
    expect(text).not.toContain("Billing audit");
  }
});
