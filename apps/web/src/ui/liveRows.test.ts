import { describe, expect, test } from "bun:test";
import { ApprovalRequest, HostId, HostInfo, type SessionState } from "@polaris/protocol";
import type { HostView } from "../../../desktop/src/shared/api.ts";
import { hostModel, hostView } from "../../../desktop/src/renderer/routes/fixtures.testing.ts";
import { approval, at } from "../../../desktop/src/renderer/store/fixtures.testing.ts";
import type { HostModel, SessionEntry } from "../../../desktop/src/renderer/store/hostModel.ts";
import { forEveryCombination } from "../../../../packages/view-state/src/testing.ts";
import { detailText, statusText } from "./hostRows.ts";
import { hostRowsOf } from "./liveRows.ts";

const question = new ApprovalRequest({
  id: approval.id,
  sessionId: approval.sessionId,
  turnId: approval.turnId,
  kind: "question",
  title: "Which base?",
  detail: null,
  options: [],
  openedAt: at,
});

const withSession = (
  state: SessionState,
  patch: Pick<SessionEntry, "pendingApprovals"> & Partial<SessionEntry>
): HostModel => {
  const model = hostModel([{ id: "w1", sessions: [{ id: "s1", state }] }]);

  const sessions = new Map(
    [...model.sessions].map(([id, entry]) => [id, { ...entry, ...patch }] as const)
  );

  return { ...model, synchronized: true, sessions };
};

const needYouOf = (model: HostModel) =>
  hostRowsOf([hostView("pi")], { pi: model })[0]?.counts?.needYou;

describe("Your hosts counts", () => {
  test("an Interrupted Turn waiting on Continue needs you", () => {
    expect(needYouOf(withSession("needs-you", { pendingApprovals: [] }))).toBe(1);
  });

  test("a quiet Lead's question does not, but its other requests do", () => {
    forEveryCombination(
      { quietLead: [false, true], request: [question, approval] },
      ({ quietLead, request }) => {
        const model = withSession("needs-you", { pendingApprovals: [request], quietLead });

        expect(needYouOf(model)).toBe(quietLead && request.kind === "question" ? 0 : 1);
      }
    );
  });
});

const offline = (patch: Partial<HostView["status"]> = {}): HostView => {
  const view = hostView("pi", "offline");

  return { ...view, status: { ...view.status, ...patch } };
};

const SEEN = Date.parse("2026-12-16T10:00:00.000Z");

const mismatch = {
  kind: "needs-attention",
  reason: "protocol-mismatch",
  detail: "Update this host from the desktop app.",
  older: "daemon",
} as const;

describe("Your hosts before a Host answers", () => {
  test("an offline Host shows when the Account Server last saw it", () => {
    const [row] = hostRowsOf(
      [offline()],
      {},
      { pi: { daemonVersion: "0.14.0", lastSeenAt: SEEN } }
    );

    expect(row && statusText(row.status, SEEN + 2 * 3_600_000)).toBe("Offline · last seen 2h ago");
  });

  test("an outdated Host names its version, preferring the one it said in hello", () => {
    const hint = { pi: { daemonVersion: "0.13.0", lastSeenAt: null } };
    const state = { state: "needs-attention", failure: mismatch } as const;
    const [listed] = hostRowsOf([offline(state)], {}, hint);

    const host = new HostInfo({
      hostId: HostId.make("pi"),
      hostname: "pi",
      platform: "linux-arm64",
      daemonVersion: "0.14.0",
      homeDir: "/home/pi",
      startedAt: at,
    });

    const said = { ...state, host };
    const [answered] = hostRowsOf([offline(said)], {}, hint);

    expect(listed && detailText(listed)).toBe("Daemon 0.13.0");
    expect(answered && detailText(answered)).toBe("Daemon 0.14.0");
  });
});
