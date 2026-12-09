import { expect } from "bun:test";
import {
  AgentSession,
  ConstellationId,
  EventEnvelope,
  HostId,
  Sequence,
  SessionId,
  TelemetryInstallationId,
  Turn,
  TurnId,
  WorkspaceId,
  type DomainEvent,
} from "@polaris/protocol";
import {
  checkPlausible,
  decodeTelemetryReport,
  type HourlyTelemetryReport,
} from "@polaris/telemetry";
import type { ReportMetadata } from "./index.ts";

export const INSTALL_ID = TelemetryInstallationId.make("a".repeat(64));

export const META: ReportMetadata = {
  installationId: INSTALL_ID,
  channel: "stable",
  appVersion: "0.14.0",
  origin: "live",
  environment: {
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
    harnesses: [{ harness: "claude", version: "2.1.283" }],
  },
};

export const NOW_MS = Date.parse("2026-12-09T12:00:00.000Z");

export const WS = WorkspaceId.make("ws-1");

export const HOST = HostId.make("host-1");

export const CID = ConstellationId.make("c-1");

export const makeEnvBuilder = () => {
  let seq = 0;

  return (occurredAt: string, event: DomainEvent): EventEnvelope =>
    new EventEnvelope({
      sequence: Sequence.make(++seq),
      occurredAt,
      commandId: null,
      event,
    });
};

export const makeSession = (
  id: string,
  overrides?: Partial<ConstructorParameters<typeof AgentSession>[0]>
): AgentSession =>
  new AgentSession({
    id: SessionId.make(id),
    workspaceId: WS,
    harness: "claude",
    title: "Session",
    cwd: "/tmp/repo",
    worktreeId: null,
    state: "starting",
    permissionMode: "supervised",
    model: "claude-opus-5-5",
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  });

export const makeTurn = (
  sessionId: string,
  turnId: string,
  overrides?: Partial<ConstructorParameters<typeof Turn>[0]>
): Turn =>
  new Turn({
    id: TurnId.make(turnId),
    sessionId: SessionId.make(sessionId),
    index: 0,
    prompt: "hello",
    attachments: [],
    model: "claude-opus-5-5",
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: "2026-12-09T10:05:00.000Z",
    endedAt: null,
    ...overrides,
  });

export const assertSchemaAndPlausible = (reports: ReadonlyArray<HourlyTelemetryReport>) => {
  for (const report of reports) {
    const decoded = decodeTelemetryReport(report);
    const plausible = checkPlausible(decoded, { now: NOW_MS });

    expect(plausible.ok).toBe(true);
  }
};
