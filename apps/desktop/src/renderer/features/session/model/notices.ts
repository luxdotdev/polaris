/**
 * The composer's notice strip (DESIGN.md, Chrome redesign: The composer): what there is to
 * know now, by priority. The strip shows the first and keeps the rest behind "+n".
 */
import { commandDetail, type ApprovalRequest, type HarnessKind } from "@polaris/protocol";
import { CONTEXT_NEARLY_FULL } from "./meta.ts";
import type { Outgoing } from "./outbox.ts";
import type { ScheduledTurn } from "./scheduledTurns.ts";
import type { TodoList } from "./todoList.ts";
import type { UsageLow } from "./usageLow.ts";
import { dataWants } from "../../data/approval/model.ts";
import { approvalAsker } from "./polarisSubagent.ts";

export type Notice =
  | {
      readonly kind: "approval";
      readonly request: ApprovalRequest;
      /** The asking Subagent's moon (its place, and a Polaris one's Harness); null for the lead's. */
      readonly moon: NoticeMoon | null;
    }
  /** The working line; it reads the to-do in progress when the agent keeps a list. */
  | { readonly kind: "working"; readonly todo: TodoList | null }
  /** The to-do list on its own row, only while the Turn waits (an approval, a stop). */
  | { readonly kind: "todo"; readonly list: TodoList }
  | { readonly kind: "queued"; readonly entries: ReadonlyArray<Outgoing> }
  /** Turns an agent scheduled into this session, soonest first (`scheduledTurns`). */
  | {
      readonly kind: "scheduled";
      readonly entries: ReadonlyArray<ScheduledTurn>;
      /** "next today at 15:00", read when the strip was drawn. */
      readonly next: string;
    }
  | { readonly kind: "context"; readonly share: number }
  | { readonly kind: "usage"; readonly low: UsageLow }
  | { readonly kind: "limited"; readonly resetsAt: string | null }
  | { readonly kind: "fanout"; readonly subagents: number };

export interface NoticeMoon {
  readonly index: number;
  readonly harness: HarnessKind | null;
}

/** A roster row as a request's moon finds it: by Subagent id, or a Polaris one's session. */
interface MoonRow {
  readonly id: string;
  readonly index: number;
  readonly harness?: HarnessKind | null;
  readonly session?: string | null;
}

export interface NoticeInput {
  readonly approvals: ReadonlyArray<ApprovalRequest>;
  readonly working: boolean;
  /** A Stop is on its way or unconfirmed: the working line says so instead of the to-do. */
  readonly stopping?: boolean;
  /** The agent's todo list while its Turn works (`todoList`). */
  readonly todo: TodoList | null;
  readonly outbox: ReadonlyArray<Outgoing>;
  /** Turns an agent scheduled into this session, soonest first, and when the first is due. */
  readonly scheduled?: { readonly entries: ReadonlyArray<ScheduledTurn>; readonly next: string };
  /** The share of the context window in use; null when the window is unknown. */
  readonly contextShare: number | null;
  /** The user closed the nearly-full notice at this share or above it. */
  readonly contextDismissedAt: number | null;
  /** A Plan Limit window of this Harness and Model running low (`usageLow`). */
  readonly usage?: UsageLow | null;
  readonly limited: boolean;
  readonly resetsAt: string | null;
  /** The session's Subagents with their moons (`subagentRoster`), for a Subagent's request. */
  readonly subagents?: ReadonlyArray<MoonRow>;
  /** The Turn fanned out to this many Subagents and may become a Constellation (`fanOut`). */
  readonly fanOut?: number | null;
}

const moonOf = (request: ApprovalRequest, input: NoticeInput): NoticeMoon | null => {
  const polaris = request.subagent?.sessionId;

  if (polaris === undefined && request.subagentId === null) return null;

  const row = input.subagents?.find((s) =>
    polaris === undefined ? s.id === request.subagentId : s.session === polaris
  );

  return row === undefined ? null : { index: row.index, harness: row.harness ?? null };
};

const nearlyFull = (input: NoticeInput): number | null => {
  const share = input.contextShare;

  if (share === null || share < CONTEXT_NEARLY_FULL) return null;

  return input.contextDismissedAt !== null && share <= input.contextDismissedAt ? null : share;
};

/** Every notice that applies, highest priority first; the Goal joins once Goals exist (ENG-503). */
export const notices = (input: NoticeInput): ReadonlyArray<Notice> => {
  const queued = input.outbox.filter((o) => o.kind === "queued" && o.status === "waiting");
  const share = nearlyFull(input);
  const first = input.approvals[0];

  return [
    first === undefined
      ? null
      : { kind: "approval" as const, request: first, moon: moonOf(first, input) },
    input.working
      ? { kind: "working" as const, todo: input.stopping === true ? null : input.todo }
      : null,
    input.working || input.todo === null ? null : { kind: "todo" as const, list: input.todo },
    queued.length === 0 ? null : { kind: "queued" as const, entries: queued },
    input.scheduled === undefined || input.scheduled.entries.length === 0
      ? null
      : { kind: "scheduled" as const, ...input.scheduled },
    share === null ? null : { kind: "context" as const, share },
    // The limited row already says the limit is reached, with its reset.
    input.usage == null || input.limited ? null : { kind: "usage" as const, low: input.usage },
    input.limited ? { kind: "limited" as const, resetsAt: input.resetsAt } : null,
    input.fanOut == null ? null : { kind: "fanout" as const, subagents: input.fanOut },
  ].filter((n) => n !== null);
};

export interface StripLayout {
  /** The row shown: the top notice. */
  readonly shown: ReadonlyArray<Notice>;
  /** The rest, behind "+n". */
  readonly behind: ReadonlyArray<Notice>;
}

/** One notice at a time; the working line carries the to-do list itself. */
export const stripLayout = (all: ReadonlyArray<Notice>): StripLayout => ({
  shown: all.slice(0, 1),
  behind: all.slice(1),
});

const WANTS: Readonly<Record<ApprovalRequest["kind"], string>> = {
  grant: "wants session authority",
  command: "wants to run",
  "file-change": "wants to change files",
  tool: "wants to use a tool",
  question: "has a question",
  secret: "is asking for a secret",
  app: "wants to use an app",
  "headed-input": "needs keyboard or mouse input",
  "computer-use": "wants computer use",
};

/**
 * How the strip announces a request. It never decides one: the strip truncates, so Approve and
 * Deny stay on the full card in the conversation, where the whole request is shown.
 */
export const approvalNotice = (request: ApprovalRequest) => {
  return {
    /** A Polaris Subagent's name, "A subagent" for a Harness's; null when the Harness asks. */
    asker: approvalAsker(request) ?? (request.subagentId === null ? null : "A subagent"),
    wants:
      dataWants(request) ??
      (request.grant?.kind === "schedule"
        ? "wants to make or change a schedule"
        : WANTS[request.kind]),
    shown: request.kind === "command" ? (request.commandText ?? commandDetail(request).rest) : null,
  };
};
