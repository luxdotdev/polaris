/**
 * One row of Your hosts, decided from the Host's Connection State and its failure in one place
 * (ADR 0145), so the status, the line under the name and the attention card can't disagree.
 */
import { Data } from "effect";
import type { ConnectionState } from "@polaris/protocol";
import type { ConnectionFailureView } from "../../../desktop/src/shared/api.ts";

export type HostRowStatus = Data.TaggedEnum<{
  Connected: { readonly latencyMs: number | null };
  Reconnecting: Record<never, never>;
  Offline: { readonly lastSeenAt: number | null };
  /** The Host's Daemon speaks an older protocol than the Web App: upgrade it from a Desktop App. */
  UpdateHost: { readonly daemonVersion: string | null };
  /** The Host is newer than this page: reloading gets the current Web App. */
  ReloadPage: Record<never, never>;
  /** Any other Needs Attention, in the Daemon's or the Relay's words. */
  NeedsAttention: { readonly detail: string };
}>;

export const HostRowStatus = Data.taggedEnum<HostRowStatus>();

export interface HostRowInput {
  readonly state: ConnectionState;
  readonly failure: Pick<ConnectionFailureView, "kind" | "reason" | "detail" | "older"> | null;
  readonly latencyMs: number | null;
  readonly lastSeenAt: number | null;
  readonly daemonVersion: string | null;
}

const attentionOf = (input: HostRowInput): HostRowStatus => {
  const failure = input.failure;

  if (failure?.reason === "protocol-mismatch" && failure.older === "daemon")
    return HostRowStatus.UpdateHost({ daemonVersion: input.daemonVersion });

  if (failure?.reason === "protocol-mismatch" && failure.older === "client")
    return HostRowStatus.ReloadPage();

  return HostRowStatus.NeedsAttention({
    detail: failure === null || failure.detail === "" ? "It refused this browser." : failure.detail,
  });
};

export const hostRowStatusOf = (input: HostRowInput): HostRowStatus => {
  switch (input.state) {
    case "connected":
      return HostRowStatus.Connected({ latencyMs: input.latencyMs });
    case "reconnecting":
      return HostRowStatus.Reconnecting();
    case "offline":
      return HostRowStatus.Offline({ lastSeenAt: input.lastSeenAt });
    case "needs-attention":
      return attentionOf(input);
  }
};

/** What the Host holds, counted from its feed; null until it has synchronized. */
export interface HostCounts {
  readonly workspaces: number;
  readonly sessions: number;
  readonly needYou: number;
}

export interface HostRow {
  readonly key: string;
  readonly label: string;
  readonly colour: string | null;
  readonly status: HostRowStatus;
  readonly counts: HostCounts | null;
}

const MINUTE = 60_000;

const HOUR = 60 * MINUTE;

const DAY = 24 * HOUR;

/** "just now", "5m ago", "2h ago", "3d ago". */
export const agoText = (at: number, now: number): string => {
  const gone = Math.max(0, now - at);

  if (gone < MINUTE) return "just now";

  if (gone < HOUR) return `${Math.floor(gone / MINUTE)}m ago`;

  if (gone < DAY) return `${Math.floor(gone / HOUR)}h ago`;

  return `${Math.floor(gone / DAY)}d ago`;
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "4 workspaces · 6 agent sessions"; the need-you part is drawn apart, in its signal colour. */
export const countsText = (counts: HostCounts): string =>
  `${plural(counts.workspaces, "workspace", "workspaces")} · ${plural(counts.sessions, "agent session", "agent sessions")}`;

export const needYouText = (count: number): string | null =>
  count === 0 ? null : `${count} need${count === 1 ? "s" : ""} you`;

export const statusText = (status: HostRowStatus, now: number): string | null =>
  HostRowStatus.$match(status, {
    Connected: ({ latencyMs }) =>
      latencyMs === null ? "Connected" : `Connected · ${latencyMs} ms`,
    Reconnecting: () => "Reconnecting…",
    Offline: ({ lastSeenAt }) =>
      lastSeenAt === null ? "Offline" : `Offline · last seen ${agoText(lastSeenAt, now)}`,
    UpdateHost: () => null,
    ReloadPage: () => null,
    NeedsAttention: () => null,
  });

/** The line under a Host's name. */
export const detailText = (row: HostRow): string | null =>
  HostRowStatus.$match(row.status, {
    Connected: () => (row.counts === null ? "Reading its agent sessions…" : countsText(row.counts)),
    Reconnecting: () => "Its agent sessions appear when it's back",
    Offline: () => "Its agent sessions appear when it's back",
    UpdateHost: ({ daemonVersion }) => (daemonVersion === null ? null : `Daemon ${daemonVersion}`),
    ReloadPage: () => null,
    NeedsAttention: () => null,
  });

export interface AttentionCard {
  readonly title: string;
  readonly body: string;
  readonly reload: boolean;
}

/** The card under a Host that Needs Attention; null when it needs nothing. */
export const attentionCardOf = (row: HostRow): AttentionCard | null =>
  HostRowStatus.$match(row.status, {
    Connected: () => null,
    Reconnecting: () => null,
    Offline: () => null,
    UpdateHost: ({ daemonVersion }) => ({
      title: `Update Polaris on ${row.label} from the Desktop App`,
      body: `${daemonVersion === null ? "Its daemon is" : `Its daemon is ${daemonVersion},`} older than the Web App needs. Its agent sessions keep working there.`,
      reload: false,
    }),
    ReloadPage: () => ({
      title: "Reload to update the Web App",
      body: `${row.label} runs a newer Polaris than this page.`,
      reload: true,
    }),
    NeedsAttention: ({ detail }) => ({
      title: `${row.label} can't be opened here`,
      body: detail,
      reload: false,
    }),
  });
