/** `hosts`' text (README: `hosts`): each Host's state and summary, the caller's sessions first. */
import type {
  RemoteFinding,
  RemoteHostSummary,
  RemoteSessionRef,
  RemoteSessionState,
} from "@polaris/protocol";
import { Match } from "effect";

export interface HostView {
  readonly name: string;
  readonly lastSeenAt: Date | null;
  /** The Host's summary, or why there is none. */
  readonly answer:
    | { readonly ok: true; readonly value: RemoteHostSummary }
    | { readonly ok: false; readonly finding: RemoteFinding };
}

export const NO_HOSTS =
  "No host allows remote agents yet. The user turns it on in the Polaris Desktop App: Settings › Remote Access › Remote agents.";

const NEXT =
  "Next: delegate {host, workspace, prompt} starts work, or delegate {session, prompt} gives one of your sessions more; session {host, session} reads one.";

const stateLabel = (state: RemoteSessionState) =>
  Match.value(state).pipe(
    Match.when("starting", () => "Starting"),
    Match.when("working", () => "Working"),
    Match.when("needs-you", () => "Needs You"),
    Match.when("idle", () => "Idle"),
    Match.when("in-terminal", () => "In Terminal"),
    Match.when("dormant", () => "Dormant"),
    Match.when("failed", () => "Failed"),
    Match.when("limited", () => "Limited"),
    Match.when("archived", () => "Archived"),
    Match.exhaustive
  );

/** `12 min`, `2 h`, `3 d`: how long ago `then` was. */
export const ago = (then: Date, now: number) => {
  const seconds = Math.max(0, Math.round((now - then.getTime()) / 1000));

  if (seconds < 60) return `${seconds} s`;

  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;

  if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)} h`;

  return `${Math.round(seconds / 86400)} d`;
};

const sessionLine = (session: RemoteSessionRef, now: number) => {
  const since = Date.parse(session.since);
  const time = Number.isNaN(since) ? "" : ` for ${ago(new Date(since), now)}`;

  return `    ${session.name} · ${session.title} · ${session.workspace} · ${stateLabel(session.state)}${time}`;
};

const more = (count: number, what: string) => (count > 0 ? ` (and ${count} more ${what})` : "");

const summaryLines = (summary: RemoteHostSummary, now: number) => {
  const yours = summary.sessions.filter((s) => s.yours);
  const others = summary.sessions.filter((s) => !s.yours);
  const needing = others.filter((s) => s.state === "needs-you").length;

  const harnesses = summary.harnesses.map((h) => {
    const notes = [
      ...(h.isDefault ? ["default"] : []),
      ...(h.models.length > 0 ? [h.models.join(", ")] : []),
    ];

    return notes.length === 0 ? h.kind : `${h.kind} (${notes.join("; ")})`;
  });

  return [
    `  Workspaces: ${summary.workspaces.map((w) => w.name).join(", ") || "none"}${more(summary.workspacesOmitted, "workspaces")}`,
    `  Harnesses: ${harnesses.join(", ") || "none ready"}`,
    ...(yours.length > 0 ? ["  Your sessions:", ...yours.map((s) => sessionLine(s, now))] : []),
    ...(others.length > 0
      ? [
          `  Other sessions: ${others.length}${needing > 0 ? ` (${needing} need${needing === 1 ? "s" : ""} the user)` : ""}`,
          ...others.map((s) => sessionLine(s, now)),
        ]
      : []),
    ...(summary.sessionsOmitted > 0
      ? [`  ${summary.sessionsOmitted} more sessions are not shown; the user sees them in Polaris.`]
      : []),
  ];
};

const offlineLines = (view: HostView, now: number) => [
  `${view.name} · offline · ${view.lastSeenAt === null ? "not reached yet" : `last online ${ago(view.lastSeenAt, now)} ago`}`,
  "  Ask the user to turn it on, or start Polaris there, to use it.",
];

/** The Host answered, but refused this agent's token or account. */
const reachedButRefused = (finding: RemoteFinding) =>
  finding.code === "E-NOT-ADMITTED" || finding.code === "E-TOKEN";

const hostLines = (view: HostView, now: number): Array<string> => {
  if (view.answer.ok)
    return [
      `${view.name} · online · Polaris ${view.answer.value.version}`,
      ...summaryLines(view.answer.value, now),
    ];
  const { finding } = view.answer;

  if (reachedButRefused(finding))
    return [`${view.name} · online · not available: ${finding.message}`, `  Fix: ${finding.fix}`];

  if (finding.code === "E-GATEWAY")
    return [`${view.name} · not checked: ${finding.message}`, `  Fix: ${finding.fix}`];

  return offlineLines(view, now);
};

export const hostsText = (views: ReadonlyArray<HostView>, now: number) => {
  if (views.length === 0) return NO_HOSTS;
  const count = views.length === 1 ? "1 host allows" : `${views.length} hosts allow`;

  return [
    `${count} remote agents.`,
    ...views.map((v) => ["", ...hostLines(v, now)].join("\n")),
    "",
    NEXT,
  ].join("\n");
};

/** `structuredContent` of `hosts`. */
export const hostsStructured = (views: ReadonlyArray<HostView>) => ({
  hosts: views.map((view) => ({
    name: view.name,
    online: view.answer.ok || reachedButRefused(view.answer.finding),
    lastSeenAt: view.lastSeenAt?.toISOString() ?? null,
    summary: view.answer.ok ? view.answer.value : null,
  })),
});
