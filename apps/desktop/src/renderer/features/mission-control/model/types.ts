/**
 * Mission Control's model (CONTEXT.md, Mission Control; ADR 0141): the rows it lists, the fixed
 * sections of the empty query and the Lead summary. Frozen by C0; change it through the Lead.
 */
import type {
  ConstellationId,
  HarnessKind,
  SessionId,
  SessionState,
  Severity,
  TaskId,
  TaskState,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import type { PlaceId } from "../places/index.ts";
import type { ReviewTarget } from "../places/review.ts";

// ── Sections ────────────────────────────────────────────────────────────────

/** The empty query's sections, in their fixed order (ADR 0141). */
export const SECTION_IDS = ["needsYou", "finished", "recent", "frequent", "working"] as const;

export type SectionId = (typeof SECTION_IDS)[number];

/** Section headings, product copy (glossary terms lowercase). */
export const SECTION_LABELS: Readonly<Record<SectionId, string>> = {
  needsYou: "Needs you",
  finished: "Finished",
  recent: "Recent",
  frequent: "Frequent",
  working: "Working",
};

/** Most rows each section shows before anything is typed; S may tune these. */
export const SECTION_CAPS: Readonly<Record<SectionId, number>> = {
  needsYou: 6,
  finished: 4,
  recent: 5,
  frequent: 4,
  working: 5,
};

/** Finished drops an Unseen session this long after its Turn ended (ADR 0140). */
export const FINISHED_WINDOW_MS = 12 * 60 * 60 * 1000;

/** One section of the empty query; an empty section is left out, never sent with no items. */
export interface Section {
  readonly id: SectionId;
  readonly items: ReadonlyArray<MissionItem>;
  /** Rows past the cap, for a "+ N more" line. */
  readonly overflow: number;
}

// ── Items ───────────────────────────────────────────────────────────────────

/** Why a session or a worker needs the user. */
export type NeedsYouReason =
  | "approval"
  | "question"
  | "secret"
  | "handed-up"
  | "failed"
  | "limited";

/** A Constellation worker shown under its Lead: only one that needs the user (ENG-586). */
export interface NeedsYouWorker {
  readonly sessionId: SessionId;
  readonly taskId: TaskId;
  readonly title: string;
  /** "asks you" for an open question or approval, "handed to you" for a handed-up Claim. */
  readonly ask: "asks" | "handed";
}

interface ItemBase {
  /** Unique across Mission Control and stable across updates: the stable-rows merge keys on it. */
  readonly id: string;
  readonly title: string;
  /** The words it can be found by, beyond its title. */
  readonly aliases: ReadonlyArray<string>;
}

export interface SessionItem extends ItemBase {
  readonly kind: "session";
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly harness: HarnessKind;
  readonly state: SessionState;
  readonly needsYou: NeedsYouReason | null;
  /** When it became Unseen (`SessionSummary.unseenSince`); null when seen. */
  readonly unseenSince: string | null;
  /** When its last Turn ended or it changed, for Recent and stable tie-breaks. */
  readonly updatedAt: string;
}

/** A Constellation's Lead: one row with its star, "lead · N workers" and "N/M accepted". */
export interface LeadItem extends ItemBase {
  readonly kind: "lead";
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly constellationId: ConstellationId;
  readonly workers: number;
  readonly accepted: number;
  readonly total: number;
  /** Nested on a hairline rail under the Lead; never their own rows. */
  readonly needsYou: ReadonlyArray<NeedsYouWorker>;
}

/** A place from the registry (views, Settings sections, Review tabs). */
export interface PlaceItem extends ItemBase {
  readonly kind: "place";
  readonly placeId: PlaceId;
  /** For places on one Host (a Workspace, a Host's page); null for the app's own. */
  readonly hostKey: string | null;
}

/** What Review holds (ENG-1365): a pull request, or the open Review's file or finding. */
export interface ReviewItem extends ItemBase {
  readonly kind: "review";
  readonly placeId: PlaceId;
  readonly target: ReviewTarget;
}

/** A Worktree, listed inside its Workspace (ENG-1370); its title is the branch. */
export interface WorktreeItem extends ItemBase {
  readonly kind: "worktree";
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  /** The session working in it, which it opens; null opens the Workspace. */
  readonly sessionId: SessionId | null;
  readonly path: string;
}

/** A Turn as the UI numbers it, listed inside its session. */
export interface TurnRowItem extends ItemBase {
  readonly kind: "turn";
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly number: number;
  readonly prompt: string;
  readonly files: number;
}

/** A file the session's agent changed, listed inside it, at the last Turn that did. */
export interface ChangedFileItem extends ItemBase {
  readonly kind: "changed-file";
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly number: number;
  /** Relative to the session's folder, as Review names it. */
  readonly path: string;
}

/** Rows that only show inside a session or Workspace (Tab). */
export type InsideItem = WorktreeItem | TurnRowItem | ChangedFileItem;

/** A hand-off out of Mission Control: `>` passes the query to the Command Palette. */
export interface ActionItem extends ItemBase {
  readonly kind: "action";
  readonly action: "command-palette" | "web.signOut";
  readonly query: string;
}

/** Offered when a query matches nothing (ADR 0141). */
export interface DeadEndItem extends ItemBase {
  readonly kind: "dead-end";
  readonly action: "new-session" | "search-history";
  readonly query: string;
}

export type DesktopOnlyFeature = "terminal" | "editor";

/** A command this Client can't run, shown dimmed under `>` (the Web App, ENG-1705). */
export interface DesktopOnlyItem extends ItemBase {
  readonly kind: "desktop-only";
  readonly feature: DesktopOnlyFeature;
}

export type MissionItem =
  | SessionItem
  | LeadItem
  | PlaceItem
  | ReviewItem
  | InsideItem
  | ActionItem
  | DeadEndItem
  | DesktopOnlyItem;

export type MissionItemKind = MissionItem["kind"];

// ── Lead summary (the Lead preview) ─────────────────────────────────────────

/** Most Tasks IN PLAY lists; the rest fold into one line. */
export const IN_PLAY_CAP = 4;

/** Most GROUPS lines; the rest fold into "+ N groups, M done". */
export const GROUPS_CAP = 3;

/** IN PLAY's states, in its order: needs you, in review, blocked, working. */
export const IN_PLAY_ORDER = ["needs-you", "review", "blocked", "working"] as const;

export type InPlayState = (typeof IN_PLAY_ORDER)[number];

export interface LeadProgress {
  readonly total: number;
  readonly accepted: number;
  readonly byState: Readonly<Partial<Record<TaskState, number>>>;
  readonly needsYou: number;
}

export interface InPlayTask {
  readonly taskId: TaskId;
  readonly title: string;
  readonly state: InPlayState;
  /** The Task's worker, when it has a live Attempt. */
  readonly sessionId: SessionId | null;
}

/** "+ 2 in review · 14 working · 2 blocked": what IN PLAY left out, by state. */
export type InPlayOverflow = Readonly<Record<InPlayState, number>>;

/** A bar segment: a Task State, or needs you, which takes a Task out of its state's count. */
export type GroupSegment = TaskState | "needs-you";

export interface GroupLine {
  readonly kind: "group";
  readonly id: TaskId;
  readonly name: string;
  /** The segmented bar: needs you, blocked (the tab's bucket), else each Task's state. */
  readonly segments: Readonly<Partial<Record<GroupSegment, number>>>;
  readonly done: number;
  readonly total: number;
}

/** A Loop is one line: "↻ name round 2 of 3" and its open-Severity badge. */
export interface LoopLine {
  readonly kind: "loop";
  readonly id: TaskId;
  readonly name: string;
  readonly round: number;
  readonly cap: number;
  /** The highest open Severity; null when nothing is open. */
  readonly openSeverity: Severity | null;
  readonly openCount: number;
}

export type GroupsLine = GroupLine | LoopLine;

export interface GroupsOverflow {
  readonly groups: number;
  readonly done: number;
}

export interface PendingQuestion {
  readonly taskId: TaskId;
  readonly sessionId: SessionId;
  readonly text: string;
}

export interface LeadSummary {
  readonly progress: LeadProgress;
  readonly inPlay: ReadonlyArray<InPlayTask>;
  readonly inPlayOverflow: InPlayOverflow;
  readonly groups: ReadonlyArray<GroupsLine>;
  readonly groupsOverflow: GroupsOverflow;
  /** The question to answer first, shown above Answer ⌘↵ / Open lead ↵ / Tasks tab. */
  readonly pendingQuestion: PendingQuestion | null;
}
