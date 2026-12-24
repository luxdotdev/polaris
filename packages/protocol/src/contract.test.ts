/**
 * Compatibility of the persisted and streamed contract: events already in a
 * Host's log must keep decoding, and additions must be additive.
 */
import { describe, expect, test } from "bun:test";
import { Predicate, Schema, Struct } from "effect";
import { HarnessAvailability, HostHarnesses } from "./availability.ts";
import { CapabilityList } from "./capabilities.ts";
import { Command } from "./commands.ts";
import { ApprovalDecision, ApprovalRequest, TurnItem, TurnTrigger } from "./domain.ts";
import { SubagentSource } from "./subagents.ts";
import { DomainEvent } from "./events.ts";
import { HARNESS_CATALOGUE, harnessEntry } from "./harnesses.ts";
import { RequestId, Sequence, SessionId, TurnId } from "./ids.ts";
import { HarnessModels, SessionStreamItem, TurnDetail } from "./rpc.ts";
import {
  applyPlanLimitChange,
  PlanLimit,
  UsageBucket,
  UsageReport,
  UsageStreamItem,
} from "./usage.ts";

/** Decodes a log row or wire message exactly as it was written, as JSON text. */
const decodeEventJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(DomainEvent))
);

const decodeItemJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(SessionStreamItem))
);

describe("contract compatibility", () => {
  test("a withdrawal logged before ApprovalWithdrawn existed still decodes", () => {
    const legacy =
      '{"_tag":"ApprovalResolved","sessionId":"s","requestId":"r",' +
      '"decision":{"_tag":"Deny","reason":"Withdrawn by the Harness"},"resolvedBy":"Harness"}';

    expect(decodeEventJson(legacy)).toEqual(
      DomainEvent.cases.ApprovalResolved.make({
        sessionId: SessionId.make("s"),
        requestId: RequestId.make("r"),
        decision: ApprovalDecision.cases.Deny.make({ reason: "Withdrawn by the Harness" }),
        resolvedBy: "Harness",
      })
    );
  });

  test("reasoning, plans and sessions logged before their meta fields decode with them null", () => {
    const reasoning =
      '{"_tag":"TurnItemCompleted","sessionId":"s","turnId":"t",' +
      '"item":{"_tag":"Reasoning","id":"r","text":"Hmm"}}';

    const plan =
      '{"_tag":"TurnItemCompleted","sessionId":"s","turnId":"t",' +
      '"item":{"_tag":"Plan","id":"p","steps":[{"text":"a","status":"pending"}]}}';

    expect(decodeEventJson(reasoning)).toMatchObject({
      item: TurnItem.cases.Reasoning.make({ id: "r", text: "Hmm", startedAt: null, endedAt: null }),
    });
    expect(decodeEventJson(plan)).toMatchObject({
      item: TurnItem.cases.Plan.make({
        id: "p",
        steps: [{ text: "a", status: "pending", detail: null }],
        explanation: null,
      }),
    });
  });

  test("ItemProgress carries a full item; Synchronized with unknown extra fields still decodes", () => {
    expect(
      decodeItemJson(
        '{"_tag":"ItemProgress","turnId":"t",' +
          '"item":{"_tag":"Plan","id":"p","steps":[{"text":"a","status":"in-progress"}]}}'
      )
    ).toEqual(
      SessionStreamItem.cases.ItemProgress.make({
        turnId: TurnId.make("t"),
        item: TurnItem.cases.Plan.make({
          id: "p",
          steps: [{ text: "a", status: "in-progress", detail: null }],
          explanation: null,
        }),
        subagentId: null,
      })
    );
    expect(decodeItemJson('{"_tag":"Synchronized","sequence":3,"somethingNewer":true}')).toEqual(
      SessionStreamItem.cases.Synchronized.make({ sequence: Sequence.make(3) })
    );
  });

  const legacySession =
    '{"id":"s","workspaceId":"w","harness":"claude","title":"t","cwd":"/repo","worktreeId":null,' +
    '"state":"idle","permissionMode":"supervised","model":"opus","parentSessionId":null,' +
    '"forkedFromTurnId":null,"harnessCursor":null,"turnCount":1,"lastError":null,' +
    '"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}';

  const legacyTurn =
    '{"id":"t","sessionId":"s","index":0,"prompt":"hi","attachments":[],"status":"completed",' +
    '"checkpointBefore":null,"checkpointAfter":null,' +
    '"startedAt":"2026-01-01T00:00:00Z","endedAt":"2026-01-01T00:01:00Z"}';

  test("sessions and Turns logged before Model per Turn decode with no effort and no Model", () => {
    const created = decodeEventJson(`{"_tag":"SessionCreated","session":${legacySession}}`);
    const started = decodeEventJson(`{"_tag":"TurnStarted","turn":${legacyTurn}}`);

    expect(Predicate.isTagged(created, "SessionCreated") && created.session).toMatchObject({
      model: "opus",
      effort: null,
      contextUsage: null,
      backgroundTasks: [],
      daybreak: false,
    });
    expect(Predicate.isTagged(started, "TurnStarted") && started.turn).toMatchObject({
      model: null,
      effort: null,
      trigger: null,
      daybreak: false,
    });
  });

  const legacySubagent =
    '{"id":"a","sessionId":"s","turnId":"t","parentItemId":null,"title":"Find the callers",' +
    '"agent":"Explore","model":null,"status":"working","startedAt":"2026-01-01T00:00:00Z","endedAt":null}';

  const legacyApproval =
    '{"id":"r","sessionId":"s","turnId":"t","kind":"command","title":"Run tests",' +
    '"detail":null,"options":[],"openedAt":"2026-01-01T00:00:00Z"}';

  test("pre-Polaris Subagent logs keep their Harness roster and unattributed approvals", () => {
    const created = decodeEventJson(`{"_tag":"SessionCreated","session":${legacySession}}`);
    const started = decodeEventJson(`{"_tag":"SubagentStarted","subagent":${legacySubagent}}`);
    const approval = decodeEventJson(`{"_tag":"ApprovalRequested","request":${legacyApproval}}`);

    expect(DomainEvent.guards.SessionCreated(created) && created.session.subagent).toBeUndefined();
    expect(DomainEvent.guards.SubagentStarted(started) && started.subagent.source).toBeUndefined();
    expect(
      DomainEvent.guards.ApprovalRequested(approval) && approval.request.subagent
    ).toBeUndefined();
  });

  test("command text is additive to the approval event and to legacy Client display fields (V-542)", () => {
    const before = decodeEventJson(`{"_tag":"ApprovalRequested","request":${legacyApproval}}`);

    if (!DomainEvent.guards.ApprovalRequested(before)) throw new Error("Expected an Approval");
    expect(before.request.commandText).toBeUndefined();

    const request = Schema.decodeUnknownSync(ApprovalRequest)({
      ...Schema.encodeSync(ApprovalRequest)(before.request),
      title: "Run the tests",
      detail: "Check the project",
      commandText: "bun test",
    });

    const event = DomainEvent.cases.ApprovalRequested.make({ request });
    expect(decodeEventJson(JSON.stringify(event))).toMatchObject({
      request: { commandText: "bun test" },
    });

    const legacyDecode = Schema.decodeUnknownSync(
      Schema.Struct(Struct.omit(ApprovalRequest.fields, ["commandText"]))
    );

    expect(legacyDecode(Schema.encodeSync(ApprovalRequest)(request))).toEqual({
      ...legacyDecode(before.request),
      title: "Run the tests",
      detail: "Check the project",
    });
  });

  test("Polaris Subagent and Fork links decode as different relationships", () => {
    const session = `${legacySession.slice(0, -1)},"subagent":{"parentSessionId":"p","parentTurnId":"pt","name":"neon","background":true}}`;

    expect(decodeEventJson(`{"_tag":"SessionCreated","session":${session}}`)).toMatchObject({
      session: {
        parentSessionId: null,
        subagent: { parentSessionId: "p", parentTurnId: "pt", name: "neon", background: true },
      },
    });
  });

  test("a Polaris roster row and its report Turn carry the separate session and Turn ids", () => {
    const subagent = `${legacySubagent.slice(0, -1)},"source":{"_tag":"Polaris","sessionId":"child","harness":"antigravity","name":"neon"}}`;

    const reports =
      '{"_tag":"SubagentsReported","reports":[{"sessionId":"child","turnId":"ct","name":"neon"}]}';

    const turn = `${legacyTurn.slice(0, -1)},"trigger":${reports}}`;
    const request = `${legacyApproval.slice(0, -1)},"subagent":{"sessionId":"s","name":"neon"}}`;
    const sessionId = SessionId.make("child");

    expect(decodeEventJson(`{"_tag":"SubagentStarted","subagent":${subagent}}`)).toMatchObject({
      subagent: {
        sessionId: "s",
        turnId: "t",
        source: SubagentSource.cases.Polaris.make({
          sessionId,
          harness: "antigravity",
          name: "neon",
        }),
      },
    });
    expect(decodeEventJson(`{"_tag":"TurnStarted","turn":${turn}}`)).toMatchObject({
      turn: {
        trigger: TurnTrigger.cases.SubagentsReported.make({
          reports: [{ sessionId, turnId: TurnId.make("ct"), name: "neon" }],
        }),
      },
    });
    expect(decodeEventJson(`{"_tag":"ApprovalRequested","request":${request}}`)).toMatchObject({
      request: { sessionId: "s", turnId: "t", subagent: { sessionId: "s", name: "neon" } },
    });
  });

  test("a model list from a Daemon before gated access reads as unknown access, no gate", () => {
    const decode = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.toCodecJson(HarnessModels))
    );

    const older = decode(
      '{"harness":"codex","switchesModel":true,"fetchedAt":"2026-01-01T00:00:00Z","models":' +
        '[{"id":"gpt-daybreak-blue-latest","name":"Daybreak Blue","description":null,' +
        '"efforts":[],"defaultEffort":null,"isDefault":false}]}'
    );

    expect(older.access).toEqual({ daybreak: "unknown", cvp: "unknown" });
    expect(older.models[0]).toMatchObject({ security: false, gate: null });
  });

  test("a session of a Harness this build doesn't list still decodes", () => {
    const newer = legacySession.replace('"harness":"claude"', '"harness":"kimi"');
    const event = decodeEventJson(`{"_tag":"SessionCreated","session":${newer}}`);

    expect(Predicate.isTagged(event, "SessionCreated") && event.session.harness).toBe("kimi");
    expect(harnessEntry("kimi")).toBeUndefined();
    expect(() =>
      decodeEventJson(
        `{"_tag":"SessionCreated","session":${legacySession.replace('"claude"', '"Not A Kind"')}}`
      )
    ).toThrow();
  });

  test("commands from Clients that predate effort and origin still decode", () => {
    const decodeCommand = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.toCodecJson(Command))
    );

    const start = decodeCommand(
      '{"_tag":"StartSession","sessionId":"s","workspaceId":"w","harness":"codex",' +
        '"placement":{"_tag":"InPlace"},"permissionMode":"auto","model":null,"prompt":"hi",' +
        '"attachments":[]}'
    );

    const fork = decodeCommand(
      '{"_tag":"ForkSession","sessionId":"f","fromSessionId":"s","fromTurnId":"t","harness":"claude"}'
    );

    expect(start).toMatchObject({ effort: null });
    expect(Predicate.isTagged(start, "StartSession") && start.origin == null).toBe(true);
    expect(fork).toMatchObject({ model: null, effort: null });
  });

  test("every catalogue entry is a capability", () => {
    const decode = Schema.decodeUnknownSync(CapabilityList);

    const capabilities = HARNESS_CATALOGUE.map((harness) => harness.capability);

    expect(decode(capabilities)).toEqual(capabilities);
  });

  test("a report from before signInKind and the tested version decodes with both null", () => {
    const legacy = Schema.decodeUnknownSync(HarnessAvailability)({
      harness: "claude",
      status: "ready",
      version: "2.1.283",
      minVersion: "2.1.283",
      detail: null,
      signInArgv: ["/usr/local/bin/claude", "auth", "login"],
    });

    expect(legacy).toMatchObject({ signInKind: null, olderThanTested: null });
    // A Daemon from before ENG-1052 refuses no mode, so a Client offers them all.
    expect(legacy.permissionModes).toEqual([
      "plan",
      "supervised",
      "auto-edits",
      "auto",
      "full-access",
    ]);
  });

  test("fx provider ids survive the wire; reports from older Daemons may omit them", () => {
    const codec = Schema.toCodecJson(HarnessAvailability);
    const decode = Schema.decodeUnknownSync(codec);
    const encode = Schema.encodeSync(codec);

    const legacy = {
      harness: "fx",
      status: "ready",
      version: "0.0.18",
      minVersion: "0.0.18",
      detail: null,
      signInArgv: ["/usr/local/bin/fx", "login"],
    };

    expect(encode(decode(legacy))).not.toHaveProperty("connectedProviders");
    expect(encode(decode({ ...legacy, connectedProviders: null }))).toHaveProperty(
      "connectedProviders",
      null
    );
    expect(encode(decode({ ...legacy, connectedProviders: ["codex", "gateway"] }))).toHaveProperty(
      "connectedProviders",
      ["codex", "gateway"]
    );
  });

  test("permission modes a newer Daemon names that this build doesn't know are dropped", () => {
    const report = Schema.decodeUnknownSync(HarnessAvailability)({
      harness: "cursor",
      status: "ready",
      version: "2026.12.01",
      minVersion: "2026.12.01",
      detail: null,
      signInArgv: null,
      permissionModes: ["plan", "ask-everything", "auto-edits"],
    });

    expect(report.permissionModes).toEqual(["plan", "auto-edits"]);
  });

  test("Harness availability round-trips; a status from a newer Daemon decodes as unknown", () => {
    const report = new HostHarnesses({
      checkedAt: "2026-01-01T00:00:00Z",
      harnesses: HARNESS_CATALOGUE.map(
        (harness) =>
          new HarnessAvailability({
            harness: harness.kind,
            status: "needs-sign-in",
            version: "9.9.9",
            minVersion: harness.minVersion,
            olderThanTested: harness.testedVersion,
            signInKind: null,
            detail: "Not logged in",
            signInArgv: [`/usr/local/bin/${harness.kind}`, ...harness.setup.signInCommand.slice(1)],
          })
      ),
    });

    const codec = Schema.toCodecJson(HostHarnesses);
    const json = JSON.stringify(Schema.encodeSync(codec)(report));

    expect(Schema.decodeUnknownSync(Schema.fromJsonString(codec))(json)).toEqual(report);

    const [first] = Schema.encodeSync(HostHarnesses)(report).harnesses;
    expect(first?.status).toBe("needs-sign-in");
    expect(
      Schema.decodeUnknownSync(HarnessAvailability)({ ...first, status: "rate-limited" })
    ).toMatchObject({
      status: "unknown",
    });
  });

  test("every catalogue entry declares a tested version at or above its minimum", () => {
    for (const harness of HARNESS_CATALOGUE) {
      expect(Bun.semver.satisfies(harness.minVersion, "*")).toBe(true);
      expect(Bun.semver.order(harness.minVersion, harness.testedVersion)).toBeLessThanOrEqual(0);
    }
  });

  test("items and Turn details from before Subagents decode as the Turn's own", () => {
    const completed = decodeEventJson(
      '{"_tag":"TurnItemCompleted","sessionId":"s","turnId":"t",' +
        '"item":{"_tag":"AssistantMessage","id":"m","text":"hi"}}'
    );

    expect(completed).toMatchObject({ subagentId: null });

    const detail = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toCodecJson(TurnDetail)))(
      `{"turn":${legacyTurn},"items":[]}`
    );

    expect(detail.subagents).toEqual([]);
  });

  test("a Usage bucket from before cacheWrite1h and longContext still decodes", () => {
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(UsageBucket));

    const bucket = decode({
      hour: "2026-01-01T00:00:00Z",
      harness: "claude",
      model: "claude-opus-5-5",
      sessionId: null,
      tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 0 },
      reportedCost: null,
    });

    expect(bucket.tokens.cacheWrite1h).toBe(0);
    expect(bucket.longContext).toEqual([]);
  });

  test("legacy removals clear every scope; exact removals clear only the named window", () => {
    const wire = Schema.fromJsonString(Schema.toCodecJson(UsageStreamItem));
    const decode = Schema.decodeUnknownSync(wire);
    const encode = Schema.encodeSync(wire);

    const legacy = decode(
      '{"_tag":"PlanLimitRemoved","provider":"claude","account":null,"kind":"five-hour"}'
    );

    const weekly = PlanLimit.make({
      provider: "claude",
      account: null,
      source: "harness",
      harness: "claude",
      kind: "weekly",
      scope: null,
      windowMinutes: 10_080,
      usedPercent: 5,
      status: "ok",
      resetsAt: null,
      observedAt: "2026-12-07T00:00:00Z",
      plan: null,
    });

    const session = PlanLimit.make({ ...weekly, kind: "five-hour", windowMinutes: 300 });
    const scoped = PlanLimit.make({ ...session, scope: "opus" });
    const scopedWeekly = PlanLimit.make({ ...weekly, scope: "opus" });

    const exact = decode(
      encode(
        UsageStreamItem.cases.PlanLimitRemoved.make({
          provider: "claude",
          account: null,
          kind: "weekly",
          scope: null,
        })
      )
    );

    if (
      !UsageStreamItem.guards.PlanLimitRemoved(legacy) ||
      !UsageStreamItem.guards.PlanLimitRemoved(exact)
    )
      throw new Error("Expected removal frames");

    expect(applyPlanLimitChange([weekly, session, scoped, scopedWeekly], legacy)).toEqual([
      weekly,
      scopedWeekly,
    ]);
    expect(applyPlanLimitChange([weekly, session, scoped, scopedWeekly], exact)).toEqual([
      session,
      scoped,
      scopedWeekly,
    ]);
  });

  test("Usage from a Daemon without the indexing marker reads as caught up", () => {
    const report = Schema.decodeUnknownSync(Schema.toCodecJson(UsageReport))({
      buckets: [],
      indexedAt: null,
    });

    const codec = Schema.toCodecJson(UsageStreamItem);

    const { indexing: _dropped, ...older } = Schema.encodeSync(UsageStreamItem.cases.UsageChanged)(
      UsageStreamItem.cases.UsageChanged.make({
        buckets: [],
        indexedAt: "2026-01-01T00:00:00Z",
        indexing: true,
      })
    );

    const changed = Schema.decodeUnknownSync(codec)(older);

    expect(report.indexing).toBe(false);
    expect(changed).toMatchObject({ indexing: false });
  });
});
