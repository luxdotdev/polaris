/**
 * A synthetic running constellation: twelve tasks over four groups, B3's claim handed to you and
 * C3's waiting too. The Output's tests read it, and `-polarisDevOutput lead|worker` shows it.
 */
import {
  Attempt,
  AttemptCause,
  AttemptId,
  CheckReceipt,
  Claim,
  Constellation,
  ConstellationId,
  type ConstellationQuestion,
  ConstellationSettings,
  ExitCondition,
  Loop,
  type OpenQuestion,
  HarnessSelection,
  HostId,
  SessionId,
  Task,
  TaskId,
  TaskProjection,
  WorkspaceId,
} from "@polaris/protocol";
import type { ConstellationSource } from "../model.ts";

/** B3's claim summary. */
export const B3_SUMMARY =
  "Hosts render as instrument rows with round trip, route and connection state. Reconnecting and offline hosts sort first.";

const ago = (now: number, minutes: number) => new Date(now - minutes * 60_000).toISOString();

const BANDS = {
  A: "settings",
  B: "hosts",
  C: "review",
  D: "duo",
} as const satisfies Record<string, string>;

const TASKS: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
  ["A1", "Theme tokens on mobile", []],
  ["B1", "Connection State dots", []],
  ["A2", "Appearance cards", ["A1"]],
  ["B2", "Host details sheet", ["A1", "B1"]],
  ["C2", "Review queue hero", []],
  ["A3", "Motion row", ["A2"]],
  ["B3", "Hosts as instrument rows in Settings", ["B2"]],
  ["C3", "Findings pager", ["B2"]],
  ["D3", "Monitor on the horizon", ["C2"]],
  ["A4", "Settings merged", ["A3", "B3"]],
  ["C4", "Review merged", ["C3"]],
  ["D4", "Duo merged", ["D3"]],
];

const STATES = {
  A1: "done",
  B1: "done",
  A2: "done",
  B2: "done",
  C2: "done",
  A3: "working",
  B3: "review",
  C3: "review",
  D3: "working",
} as const satisfies Record<string, TaskProjection["state"]>;

const bandOf = (id: string): string | null =>
  Object.entries(BANDS).find(([letter]) => id.startsWith(letter))?.[1] ?? null;

const stateOf = (id: string): TaskProjection["state"] | null =>
  Object.entries(STATES).find(([task]) => task === id)?.[1] ?? null;

const task = ([id, title, deps]: (typeof TASKS)[number], parent: string | null) =>
  new Task({
    id: TaskId.make(id),
    title,
    kind: id.endsWith("4") ? "gate" : "task",
    brief: "",
    deps: deps.map((d) => TaskId.make(d)),
    area: [],
    criteria: [],
    suggested: new HarnessSelection({ harness: id === "B3" ? "codex" : "claude" }),
    group: bandOf(id),
    parent: parent === null ? null : TaskId.make(parent),
    revision: 0,
    canceled: false,
  });

const passed = (label: string) =>
  CheckReceipt.cases.Reported.make({ label, text: "ok", command: label, exitCode: 0 });

const claim = (
  summary: string,
  head = "4c19e2a7d0b1",
  questions: ReadonlyArray<ConstellationQuestion> = []
) =>
  new Claim({
    branch: "lucas/eng-559-hosts",
    head,
    commits: ["4c19e2a7d0b1", "9a01f3c2b7e4", "d2e8c1a0f5b6", "71b0c4e2a9d3"],
    receipts: [passed("bun run typecheck"), passed("bun test apps/mobile"), passed("bun run lint")],
    notDone: [],
    followups: [],
    questions,
    outsideArea: [],
    decisions: [],
    summary,
  });

const attempt = (id: string, now: number, extra: Partial<Attempt>) =>
  new Attempt({
    id: AttemptId.make(`${id}-a${extra.revision ?? 1}`),
    taskId: TaskId.make(id),
    revision: 1,
    cause: AttemptCause.cases.Initial.make({}),
    by: SessionId.make("lead"),
    sessionId: SessionId.make(`${id}-worker`),
    hostId: HostId.make("vega-studio"),
    worktree: `/w/${id}`,
    branch: id,
    base: "main",
    state: "working",
    claimedAt: null,
    approvedByUserAt: null,
    handedUpAt: null,
    handedUpReason: null,
    nudgedAt: null,
    startedAt: ago(now, 60),
    ...extra,
  });

/** `lostLast` lists B3's lost first attempt after its handed one, as a Host may order them. */
/** S1, a Loop declared third whose Round 2 of 3 runs B2; `withLoop` adds it. */
const loopTask = () =>
  new Task({
    id: TaskId.make("S1"),
    title: "Relay pairing",
    kind: "task",
    brief: "",
    deps: [],
    area: [],
    criteria: [],
    suggested: null,
    group: null,
    parent: null,
    revision: 0,
    canceled: false,
  });

const relayLoop = () =>
  new Loop({
    taskId: TaskId.make("S1"),
    until: ExitCondition.cases.Checks.make({}),
    cap: 3,
    round: 2,
    status: "running",
    rounds: [],
    endedBy: null,
    endedReason: null,
    handedUpAt: null,
    handedUpReason: null,
  });

const tasksOf = (withLoop: boolean) => {
  const tasks = TASKS.map((t) => task(t, withLoop && t[0] === "B2" ? "S1" : null));

  return withLoop ? [...tasks.slice(0, 2), loopTask(), ...tasks.slice(2)] : tasks;
};

/** Variations on the synthetic graph that tests and the development build need. */
export interface PaperOptions {
  /** Attempts the user's Accept approved: their claims no longer wait on the user. */
  readonly approved?: ReadonlyArray<string>;
  /** Tasks the Host projects as ready, nothing blocking them. */
  readonly ready?: ReadonlyArray<string>;
  readonly openQuestions?: ReadonlyArray<OpenQuestion>;
  /** Questions to the user in B3's or C3's claim. */
  readonly claimQuestions?: Readonly<Record<string, ReadonlyArray<ConstellationQuestion>>>;
  /** B3 or C3 claimed again on the same Attempt at this head: no longer handed to the user. */
  readonly reclaimed?: Readonly<Record<string, string>>;
  /** A3 or D3 (the working Tasks) with its Worker on another Host than the graph's. */
  readonly workerHosts?: Readonly<Record<string, string>>;
}

const graph = (
  now: number,
  tasks: ReadonlyArray<Task>,
  attempts: ReadonlyArray<Attempt>,
  extra: Pick<Constellation, "loops" | "openQuestions">
) =>
  new Constellation({
    id: ConstellationId.make("paper"),
    workspaceId: WorkspaceId.make("polaris"),
    hostId: HostId.make("vega-studio"),
    leadSessionId: SessionId.make("lead"),
    name: "Hosts in Settings",
    state: "running",
    revision: 12,
    settings: new ConstellationSettings({}),
    tasks,
    loops: extra.loops,
    openQuestions: extra.openQuestions,
    attempts,
    pendingNotifications: [],
    createdAt: ago(now, 72),
    updatedAt: ago(now, 12),
  });

const projection = (
  id: string,
  state: TaskProjection["state"],
  latest: string | null,
  blockedBy: ReadonlyArray<string>
) =>
  new TaskProjection({
    taskId: TaskId.make(id),
    state,
    latestAttemptId: latest === null ? null : AttemptId.make(latest),
    blockedBy: blockedBy.map((d) => TaskId.make(d)),
    gatePromoted: false,
    stale: false,
    branchFetched: true,
    liveness: null,
  });

export const paperConstellation = (
  now: number,
  lostLast = false,
  withLoop = false,
  options: PaperOptions = {}
): ConstellationSource => {
  const lost = attempt("B3", now, { revision: 0, state: "lost" });
  const approved = new Set(options.approved ?? []);
  const ready = new Set(options.ready ?? []);

  const handedUp = (id: string, summary: string, revision: number) => {
    const asked = options.claimQuestions?.[id] ?? [];
    const head = options.reclaimed?.[id];

    const a = attempt(id, now, {
      revision,
      state: "review",
      claimedAt: ago(now, 18),
      handedUpAt: head === undefined ? ago(now, 12) : null,
      claim: claim(summary, head, asked),
    });

    return approved.has(a.id)
      ? attempt(id, now, {
          revision,
          state: "review",
          claimedAt: ago(now, 18),
          handedUpAt: ago(now, 12),
          approvedByUserAt: ago(now, 0),
          claim: claim(summary),
        })
      : a;
  };

  const hostOf = (id: string) => {
    const hostId = options.workerHosts?.[id];

    return hostId === undefined ? {} : { hostId: HostId.make(hostId) };
  };

  const attempts = [
    ...(lostLast ? [] : [lost]),
    handedUp("B3", B3_SUMMARY, 2),
    handedUp("C3", "The findings pager moves between findings, tinted by severity.", 1),
    ...["A3", "D3"].map((id) => attempt(id, now, hostOf(id))),
    ...(lostLast ? [lost] : []),
  ];

  const latest = new Map(attempts.map((a) => [String(a.taskId), String(a.id)]));

  const constellation = graph(now, tasksOf(withLoop), attempts, {
    loops: withLoop ? [relayLoop()] : [],
    openQuestions: options.openQuestions ?? [],
  });

  const projections = TASKS.map(([id, , deps]) => {
    const state = stateOf(id);

    if (ready.has(id)) return projection(id, "ready", latest.get(id) ?? null, []);

    return projection(id, state ?? "waiting", latest.get(id) ?? null, state === null ? deps : []);
  });

  return { constellation, projections };
};

/** `n` ungrouped Tasks in a chain, each working on one Attempt: a large rail. */
export const largeConstellation = (n: number, now: number): ConstellationSource => {
  const ids = Array.from({ length: n }, (_, k) => `T${k + 1}`);

  const tasks = ids.map((id, k) =>
    task([id, `Task ${k + 1}`, k === 0 ? [] : [ids[k - 1] ?? id]], null)
  );

  return {
    constellation: graph(
      now,
      tasks,
      ids.map((id) => attempt(id, now, {})),
      {
        loops: [],
        openQuestions: [],
      }
    ),
    projections: ids.map((id) => projection(id, "working", `${id}-a1`, [])),
  };
};
