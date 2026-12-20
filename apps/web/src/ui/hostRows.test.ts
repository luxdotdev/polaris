import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "../../../../packages/view-state/src/testing.ts";
import {
  agoText,
  attentionCardOf,
  detailText,
  type HostRow,
  hostRowStatusOf,
  statusText,
} from "./hostRows.ts";

const FAILURES = [
  null,
  { kind: "transient", reason: "unreachable", detail: "relay closed", older: undefined },
  { kind: "needs-attention", reason: "protocol-mismatch", detail: "speaks 40", older: "daemon" },
  { kind: "needs-attention", reason: "protocol-mismatch", detail: "speaks 44", older: "client" },
  {
    kind: "needs-attention",
    reason: "unauthorized",
    detail: "Unlinked on this Host",
    older: undefined,
  },
] as const;

const NOW = 1_000_000_000;

const rowOf = (input: Parameters<typeof hostRowStatusOf>[0]): HostRow => ({
  key: "pi",
  label: "Raspberry Pi 4",
  colour: null,
  status: hostRowStatusOf(input),
  counts: { workspaces: 2, sessions: 3, needYou: 1 },
});

describe("Your hosts rows", () => {
  test("a Host shows a status line or the Needs attention chip with its card, never both or neither", () => {
    forEveryCombination(
      {
        state: ["connected", "reconnecting", "offline", "needs-attention"],
        failure: FAILURES,
        daemonVersion: [null, "0.14.2"],
        lastSeenAt: [null, NOW - 7_200_000],
      },
      ({ state, failure, daemonVersion, lastSeenAt }) => {
        const row = rowOf({ state, failure, latencyMs: 38, lastSeenAt, daemonVersion });
        const status = statusText(row.status, NOW);
        const card = attentionCardOf(row);

        expect(status === null).toBe(state === "needs-attention");
        expect(card === null).toBe(state !== "needs-attention");
      }
    );
  });

  test("only an older Daemon asks for an update from the Desktop App, naming its version when known", () => {
    forEveryCombination(
      { failure: FAILURES, daemonVersion: [null, "0.14.2"] },
      ({ failure, daemonVersion }) => {
        const row = rowOf({
          state: "needs-attention",
          failure,
          latencyMs: null,
          lastSeenAt: null,
          daemonVersion,
        });

        const card = attentionCardOf(row);
        const olderDaemon = failure?.reason === "protocol-mismatch" && failure.older === "daemon";

        expect(card?.title === "Update Polaris on Raspberry Pi 4 from the Desktop App").toBe(
          olderDaemon
        );
        expect(card?.reload).toBe(
          failure?.reason === "protocol-mismatch" && failure.older === "client"
        );

        if (olderDaemon)
          expect(detailText(row)).toBe(daemonVersion === null ? null : `Daemon ${daemonVersion}`);
      }
    );
  });

  test("another refusal reads in the Host's own words", () => {
    const row = rowOf({
      state: "needs-attention",
      failure: FAILURES[4],
      latencyMs: null,
      lastSeenAt: null,
      daemonVersion: null,
    });

    expect(attentionCardOf(row)?.body).toBe("Unlinked on this Host");
  });

  test("an away Host says its sessions come back with it; a connected one counts them", () => {
    const base = { failure: null, latencyMs: 38, lastSeenAt: NOW - 7_200_000, daemonVersion: null };

    expect(detailText(rowOf({ ...base, state: "offline" }))).toBe(
      "Its agent sessions appear when it's back"
    );
    expect(statusText(rowOf({ ...base, state: "offline" }).status, NOW)).toBe(
      "Offline · last seen 2h ago"
    );
    expect(detailText(rowOf({ ...base, state: "connected" }))).toBe(
      "2 workspaces · 3 agent sessions"
    );
    expect(statusText(rowOf({ ...base, state: "connected" }).status, NOW)).toBe(
      "Connected · 38 ms"
    );
    expect(detailText({ ...rowOf({ ...base, state: "connected" }), counts: null })).toBe(
      "Reading its agent sessions…"
    );
  });

  test("ago text rounds down to the largest whole unit", () => {
    expect(agoText(NOW - 30_000, NOW)).toBe("just now");
    expect(agoText(NOW - 5 * 60_000, NOW)).toBe("5m ago");
    expect(agoText(NOW - 3 * 86_400_000 - 1, NOW)).toBe("3d ago");
  });
});
