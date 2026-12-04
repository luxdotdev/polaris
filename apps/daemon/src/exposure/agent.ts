/**
 * What the `exposure` tool does for an agent: read its checkout's Services, and probe one as the
 * agent in its working Turn, so a Remote Origin asks for an Origin Approval and waits on it.
 */
import { ExposureError, type RequestId, type SessionId } from "@polaris/protocol";
import { Clock, Effect } from "effect";
import type { OriginApprovals } from "../requests/approvals/service.ts";
import type { EventStore } from "../store/EventStore.ts";
import { workingTurn } from "../store/model.ts";
import type { Exposure, ProbeResult } from "./service.ts";

/** What a probe call answers: the probed Service, or the origin it waits on the user for. */
export type ProbeAnswer =
  | { readonly kind: "probed"; readonly result: ProbeResult }
  | { readonly kind: "pending"; readonly origin: string; readonly approvalId: RequestId };

/** The MCP budget is 60 s; a probe takes up to 40 s, so the wait for an answer is short. */
const WAIT_MS = 15_000;

export type ExposureSessionTools = ReturnType<typeof sessionExposureTools>;

export const sessionExposureTools = (
  store: EventStore["Service"],
  exposure: Exposure["Service"],
  approvals: OriginApprovals["Service"]
) => {
  /** The approval each session's probe of a Service last waited on, so a retry spends its grant. */
  const grants = new Map<string, RequestId>();

  const context = Effect.fnUntraced(function* (sessionId: SessionId) {
    const record = (yield* store.model).sessions.get(sessionId);

    if (record === undefined)
      return yield* new ExposureError({
        code: "E-INPUT",
        message: "This agent session isn't on this Host.",
        fix: "Call exposure from an agent session on this Host.",
      });

    return { checkout: record.session.cwd, turn: workingTurn(record)?.id };
  });

  const read = Effect.fnUntraced(function* (sessionId: SessionId, environment?: string) {
    const { checkout } = yield* context(sessionId);

    return yield* exposure.snapshot(checkout, environment);
  });

  const probe = Effect.fnUntraced(function* (
    sessionId: SessionId,
    service: string,
    environment?: string
  ) {
    const started = yield* Clock.currentTimeMillis;
    const { checkout, turn } = yield* context(sessionId);

    if (turn === undefined)
      return yield* new ExposureError({
        code: "E-INPUT",
        message: "This agent session has no turn in flight.",
        fix: "Probe from within a turn.",
      });

    const key = `${sessionId}\u0000${service}\u0000${environment ?? ""}`;

    const attempt = (grant: RequestId | null) =>
      exposure.probe(checkout, service, { kind: "agent", sessionId, turn, grant }, environment);

    const first = yield* attempt(grants.get(key) ?? null);
    grants.delete(key);

    if (first.approval === null) return { kind: "probed", result: first } satisfies ProbeAnswer;
    const { approvalId, origin, write } = first.approval;
    const elapsed = (yield* Clock.currentTimeMillis) - started;

    const outcome = yield* approvals
      .awaitApproval(approvalId, write, Math.max(0, Math.min(WAIT_MS, 55_000 - elapsed)))
      .pipe(Effect.orElseSucceed(() => ({ status: "pending" as const })));

    if (outcome.status === "pending") {
      grants.set(key, approvalId);

      return { kind: "pending", origin, approvalId } satisfies ProbeAnswer;
    }

    // A denied grant makes the gate record `denied` Sends, which the probe reports.
    const second = yield* attempt(approvalId);

    if (second.approval !== null) grants.set(key, second.approval.approvalId);

    return { kind: "probed", result: second } satisfies ProbeAnswer;
  });

  return { read, probe };
};
