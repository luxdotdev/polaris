/**
 * The second party to a pre-existing label (ENG-1806, ADR 0129), over a real store: who may agree
 * for a Loop, through the Sweeps' stamps and through the Lead's `vulnerability_dismiss`.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSession,
  Actor,
  CommandId,
  Constellation,
  ConstellationId,
  DomainEvent,
  SessionId,
  Starter,
  Sweep,
  SweepCredit,
  SweepId,
  SweepSource,
  TaskId,
  TurnId,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityLocation,
  VULNERABILITY_VIEW_META,
  Workspace,
} from "@polaris/protocol";
import { Effect, Predicate, Schema } from "effect";
import { graphData } from "../constellation/data.ts";
import { CID, dispatched, LEAD, WS } from "../engine/constellation.testing.ts";
import { sessionVulnerabilityTools, unavailableSessions } from "../mcp/sessions/index.ts";
import { idempotency } from "../mcp/tools/idempotency.ts";
import { leadDismissTool } from "../mcp/tools/vulnerabilityDismiss.ts";
import { detail } from "../mcp/tools/vulnerabilitiesFormat.ts";
import { EventStore } from "../store/EventStore.ts";
import { emptyBook } from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { v } from "./decider.testing.ts";
import { labelAgreement } from "./labelAgreement.ts";
import { Vulnerabilities } from "./service.ts";
import { AT, fixtureSession, layerAt } from "./service.testing.ts";

const LOOP = TaskId.make("L1");

const id = (name: string) => SessionId.make(name);

type Link = Partial<typeof AgentSession.Encoded>;

const startedBy = (name: string): Link => ({
  starter: Starter.cases.AgentSession.make({ sessionId: id(name) }),
});

const subagentOf = (name: string): Link => ({
  subagent: {
    parentSessionId: id(name),
    parentTurnId: TurnId.make("t"),
    name: "helper",
    background: false,
  },
});

const forkOf = (name: string): Link => ({ parentSessionId: id(name), forkedFromTurnId: "t" });

/** The Lead's two workers, and what continues or was started by one of them, or by the Lead. */
const SESSIONS = {
  [LEAD]: {},
  worker: startedBy(LEAD),
  peer: startedBy(LEAD),
  helper: subagentOf("worker"),
  fork: forkOf("worker"),
  started: startedBy("worker"),
  orphan: subagentOf("gone"),
  "lead-helper": subagentOf(LEAD),
  "lead-fork": forkOf(LEAD),
} satisfies Record<string, Link>;

const commit = (events: ReadonlyArray<DomainEvent>) =>
  EventStore.use((store) =>
    store.commit({ commandId: null, decide: () => Effect.succeed(events) })
  );

const ours = new Constellation(graphData(dispatched().graph));

const seeded = commit([
  DomainEvent.cases.WorkspaceRegistered.make({
    workspace: new Workspace({
      id: WS,
      path: "/code/ws",
      name: "ws",
      isGitRepo: false,
      worktreeRoot: "/code/ws.worktrees",
      hidden: false,
      registeredAt: AT,
    }),
  }),
  ...Object.entries(SESSIONS).map(([name, link]) => {
    const session = Schema.decodeSync(AgentSession)({
      ...Schema.encodeSync(AgentSession)(fixtureSession(id(name), WS, "claude", null)),
      ...link,
    });

    return DomainEvent.cases.SessionCreated.make({ session, starter: session.starter });
  }),
  DomainEvent.cases.ConstellationStarted.make({
    constellationId: ours.id,
    revision: ours.revision,
    constellation: ours,
  }),
]);

interface Swept {
  readonly loop?: TaskId;
  readonly round?: number | null;
  readonly imported?: boolean;
}

const at = (line: number) =>
  VulnerabilityLocation.cases.Code.make({ path: "values.ts", lines: { start: line, end: line } });

const sweepId = (n: number) => SweepId.make(`S-${n}`);

/** Sweep `n` of `session`, stamped as the Daemon stamps a Loop worker's (`round` null: no stamp). */
const swept = (
  n: number,
  session: string,
  { loop = LOOP, round = 1, imported = false }: Swept = {}
) =>
  DomainEvent.cases.SweepStarted.make({
    sweep: new Sweep({
      id: sweepId(n),
      workspaceId: WS,
      sessionId: id(session),
      harness: "claude",
      model: null,
      source: imported
        ? new SweepSource({
            tool: "Scanner",
            version: null,
            category: null,
            format: "sarif",
            digest: "d",
          })
        : null,
      scope: "the API",
      coverage: null,
      found: [],
      noLongerFound: [],
      fixed: [],
      startedAt: AT,
      endedAt: null,
      pairing: null,
      loopOrigin: round === null ? null : { constellationId: CID, taskId: loop, round },
    }),
  });

/** Sweep `sweep` recorded V-`n`, labelled as the Daemon labels a verified one. */
const recorded = (n: number, sweep: number, preExisting = true) =>
  DomainEvent.cases.VulnerabilityRecorded.make({
    observationVerified: preExisting,
    vulnerability: new Vulnerability({
      id: v(n),
      workspaceId: WS,
      title: `Record ${n}`,
      preExisting,
      severity: "high",
      locations: [at(n)],
      description: "A validation check is missing.",
      attackScenario: "An invalid value can be accepted.",
      suggestedFix: null,
      evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
      cwe: null,
      status: "open",
      dismissal: null,
      proposedDismissal: null,
      fingerprints: [`f${n}`],
      credits: [new SweepCredit({ sweepId: sweepId(sweep), severity: "high", at: AT })],
      fixes: [],
      fixedBy: null,
      links: [],
      mergedInto: null,
      merged: [],
      recordedAt: AT,
      updatedAt: AT,
    }),
  });

const refound = (n: number, sweep: number, line = n, verified = true) =>
  DomainEvent.cases.VulnerabilityFound.make({
    workspaceId: WS,
    vulnerabilityId: v(n),
    sweepId: sweepId(sweep),
    reopens: false,
    clearsPreExisting: !verified,
    observationVerified: verified,
    severity: "high",
    locations: [at(line)],
    evidence: null,
    fingerprints: [],
  });

const merged = (from: number, into: number) =>
  DomainEvent.cases.VulnerabilitiesMerged.make({
    workspaceId: WS,
    from: v(from),
    into: v(into),
    reopens: false,
    sessionId: id("worker"),
    pairing: null,
  });

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(Effect.andThen(seeded, program).pipe(Effect.provide(layerAt(":memory:"))));

const book = EventStore.use((store) =>
  Effect.map(store.model, (model) => model.vulnerabilities?.get(WS) ?? emptyBook)
);

/** Who agreed with V-1's label for `loop` of `graph`. */
const agreedBy = (graph = ours, loop = LOOP) =>
  EventStore.use((store) =>
    Effect.map(store.model, (model) => {
      const all = model.vulnerabilities?.get(WS) ?? emptyBook;

      return labelAgreement(model, all, graph, loop)(all.vulnerabilities.get(v(1))!);
    })
  );

describe("another session agrees by finding it in the recorder's Round", () => {
  test.each<[string, ReadonlyArray<DomainEvent>, "session" | null]>([
    ["nobody else found it", [], null],
    ["another worker of the same Lead", [swept(2, "peer"), refound(1, 2)], "session"],
    ["the recorder again", [swept(2, "worker"), refound(1, 2)], null],
    ["the recorder's Subagent", [swept(2, "helper"), refound(1, 2)], null],
    ["the recorder's Fork", [swept(2, "fork"), refound(1, 2)], null],
    ["a session the recorder started", [swept(2, "started"), refound(1, 2)], null],
    ["a session whose chain can't be followed", [swept(2, "orphan"), refound(1, 2)], null],
    ["another worker, a Round later", [swept(2, "peer", { round: 2 }), refound(1, 2)], null],
    [
      "another worker, in a Round the recorder found it again in",
      [
        swept(2, "peer", { round: 2 }),
        refound(1, 2),
        swept(3, "worker", { round: 2 }),
        refound(1, 3),
      ],
      "session",
    ],
    ["a Sweep of no Round", [swept(2, "peer", { round: null }), refound(1, 2)], null],
    [
      "a Sweep of another Loop",
      [swept(2, "peer", { loop: TaskId.make("L2") }), refound(1, 2)],
      null,
    ],
    ["an imported report", [swept(2, "peer", { imported: true }), refound(1, 2)], null],
    [
      "a merge that only brought another worker's record",
      [swept(2, "peer"), recorded(2, 2), merged(2, 1)],
      null,
    ],
    [
      "both merged records found by a second session of their own",
      [
        swept(2, "peer"),
        refound(1, 2),
        swept(3, "peer"),
        recorded(2, 3),
        swept(4, "worker"),
        refound(2, 4),
        merged(2, 1),
      ],
      "session",
    ],
    [
      "an agreed record that took in one nobody else found",
      [swept(2, "peer"), refound(1, 2), swept(3, "worker"), recorded(2, 3), merged(2, 1)],
      null,
    ],
  ])("%s", (_name, events, expected) =>
    run(
      Effect.gen(function* () {
        yield* commit([swept(1, "worker"), recorded(1, 1), ...events]);

        expect(yield* agreedBy()).toBe(expected);
      })
    )
  );
});

/** The real tool as `session`, and its text. */
const call = (session: string, input: Readonly<Record<string, string | boolean>>) =>
  Effect.gen(function* () {
    const service = yield* Vulnerabilities;

    const tool = leadDismissTool(
      { sessionId: id(session), ids: idempotency() },
      {
        ...unavailableSessions,
        vulnerabilities: sessionVulnerabilityTools(service, () => Effect.void),
      }
    );

    const result = yield* Effect.promise(() => tool.call(input));

    return {
      error: result.isError === true,
      text: JSON.stringify(result.content),
      view: result._meta?.[VULNERABILITY_VIEW_META],
    };
  });

const AGREE = { id: "V-1", agreePreExisting: true, note: "The check was never there." };

const userSends = (name: string, command: VulnerabilityCommand) =>
  Vulnerabilities.use((service) =>
    service.command({
      workspaceId: WS,
      caller: VulnerabilityCaller.User({ actor: Actor.cases.Client.make({}) }),
      commandId: CommandId.make(name),
      command,
    })
  );

describe("the Lead agrees with vulnerability_dismiss { agreePreExisting }", () => {
  test("its own Loops leave the record out, which stays Open and says who agreed", () =>
    run(
      Effect.gen(function* () {
        yield* commit([swept(1, "worker"), recorded(1, 1)]);
        const result = yield* call(LEAD, AGREE);

        expect(result).toMatchObject({ error: false });
        expect(result.text).toContain("V-1: you agreed it is pre-existing");
        expect(Predicate.isTagged(result.view, "Updated")).toBe(true);
        expect(yield* agreedBy()).toBe("lead");
        const record = (yield* book).vulnerabilities.get(v(1))!;

        expect(record).toMatchObject({ status: "open", dismissal: null });
        const shown = detail(record).join("\n");

        expect(shown).toContain(`Pre-existing, agreed by the Lead of ${CID}`);
        expect(shown).toContain("The check was never there.");

        // Another Constellation's Loops never take this Lead's word.
        const theirs = new Constellation({
          ...graphData(ours),
          id: ConstellationId.make("c-other"),
        });

        expect(yield* agreedBy(theirs)).toBeNull();
      })
    ));

  test.each<[string, string, Readonly<Record<string, string | boolean>>, string]>([
    ["a worker", "worker", AGREE, "E-LEAD-ONLY"],
    ["the Lead's Subagent", "lead-helper", AGREE, "E-LEAD-ONLY"],
    ["a blank note", LEAD, { ...AGREE, note: " " }, "E-NOTE-REQUIRED"],
    ["a reason beside it", LEAD, { ...AGREE, reason: "mitigated" }, "E-INPUT"],
    ["neither a reason nor an agreement", LEAD, { id: "V-1", note: "Checked." }, "E-INPUT"],
  ])("refused: %s", (_name, session, input, code) =>
    run(
      Effect.gen(function* () {
        yield* commit([swept(1, "worker"), recorded(1, 1)]);
        const result = yield* call(session, input);

        expect(result.error).toBe(true);
        expect(result.text).toContain(code);
        expect(yield* agreedBy()).toBeNull();
        expect((yield* book).vulnerabilities.get(v(1))?.status).toBe("open");
      })
    )
  );

  test.each<[string, ReadonlyArray<DomainEvent>, string]>([
    ["with no label", [swept(1, "worker"), recorded(1, 1, false)], "E-NOT-PRE-EXISTING"],
    ["the Lead recorded", [swept(1, LEAD), recorded(1, 1)], "E-LEAD-SCOPE"],
    ["the Lead's Subagent recorded", [swept(1, "lead-helper"), recorded(1, 1)], "E-LEAD-SCOPE"],
    ["the Lead's Fork recorded", [swept(1, "lead-fork"), recorded(1, 1)], "E-LEAD-SCOPE"],
    [
      "merged with one the Lead's Fork recorded",
      [swept(1, "worker"), recorded(1, 1), swept(2, "lead-fork"), recorded(2, 2), merged(2, 1)],
      "E-LEAD-SCOPE",
    ],
  ])("refused: a record %s", (_name, events, code) =>
    run(
      Effect.gen(function* () {
        yield* commit(events);
        const result = yield* call(LEAD, AGREE);

        expect(result.error).toBe(true);
        expect(result.text).toContain(code);
        expect(yield* agreedBy()).toBeNull();
      })
    )
  );

  test("refused once the user reopened it, and the reopening voids an earlier agreement", () =>
    run(
      Effect.gen(function* () {
        yield* commit([swept(1, "worker"), recorded(1, 1)]);
        yield* call(LEAD, AGREE);
        yield* userSends(
          "dismiss",
          VulnerabilityCommand.Dismiss({ vulnerabilityId: v(1), reason: "wont-fix", note: null })
        );
        yield* userSends("reopen", VulnerabilityCommand.Reopen({ vulnerabilityId: v(1) }));

        expect(yield* agreedBy()).toBeNull();
        expect((yield* call(LEAD, AGREE)).text).toContain("E-USER-REOPENED");
      })
    ));

  test("the agreement survives a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "label-agreement-"));
    const layer = () => layerAt(join(dir, "state.sqlite"));

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* seeded;
          yield* commit([swept(1, "worker"), recorded(1, 1)]);
          yield* call(LEAD, AGREE);
        }).pipe(Effect.provide(layer()))
      );

      expect(await Effect.runPromise(agreedBy().pipe(Effect.provide(layer())))).toBe("lead");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each<[string, ReadonlyArray<DomainEvent>, "lead" | null]>([
    ["the same find again keeps it", [swept(2, "worker"), refound(1, 2)], "lead"],
    ["a find elsewhere voids it", [swept(2, "worker"), refound(1, 2, 9)], null],
    ["a find that clears the label voids it", [swept(2, "worker"), refound(1, 2, 1, false)], null],
    ["a merge voids it", [swept(2, "worker"), recorded(2, 2), merged(2, 1)], null],
  ])("after it, %s", (_name, events, expected) =>
    run(
      Effect.gen(function* () {
        yield* commit([swept(1, "worker"), recorded(1, 1)]);
        yield* call(LEAD, AGREE);
        yield* commit(events);

        expect(yield* agreedBy()).toBe(expected);
      })
    )
  );
});
