/** Mission Control's words: plain, glossary terms lowercase (DESIGN.md, Mission Control: Copy). */
import { age, plural, sessionStateLabel } from "../../../shell/copy.ts";
import type { MissionItem, NeedsYouReason, NeedsYouWorker } from "../model/types.ts";
import {
  UNPINNED_ALIAS,
  HOST_PLACE,
  PAUSED_ALIAS,
  SCHEDULE_PLACE,
  WORKSPACE_PLACE,
} from "./items.ts";

export const MISSION_CONTROL_COPY = {
  title: "Mission Control",
  description: "Go to a session, workspace, host or setting",
  placeholder: "Go anywhere: a session, workspace, schedule, host or setting",
  /** The title bar's field. */
  field: "Go anywhere",
  empty: "Nothing here yet",
} as const;

const REASON: Readonly<Record<NeedsYouReason, string>> = {
  approval: "approval",
  question: "question",
  secret: "secret request",
  "handed-up": "handed to you",
  failed: "failed",
  limited: "usage limit",
};

export const WORKER_ASK: Readonly<Record<NeedsYouWorker["ask"], string>> = {
  asks: "asks you",
  handed: "handed to you",
};

/** What sits after the title, in mono: where it lives. */
export const rowDetail = (item: MissionItem): string => {
  switch (item.kind) {
    case "session":
      return item.aliases[0] ?? "";
    case "lead":
      return `lead · ${plural(item.workers, "worker")}`;
    case "place":
      if (item.placeId === HOST_PLACE) return "host";

      if (item.placeId.startsWith(`${WORKSPACE_PLACE}:`))
        return `workspace · ${item.aliases[0] ?? ""}`;

      if (item.placeId.startsWith(`${SCHEDULE_PLACE}:`))
        return `schedule · ${item.aliases[0] ?? ""}`;

      return "";
    case "action":
    case "dead-end":
    case "desktop-only":
      return "";
  }
};

/** The right-hand lane: "approval · 4m", "finished · 2m", "96/118 accepted". */
export const rowMeta = (item: MissionItem, now: number): string => {
  switch (item.kind) {
    case "session":
      if (item.needsYou !== null) return `${REASON[item.needsYou]} · ${age(item.updatedAt, now)}`;

      if (item.unseenSince !== null) return `finished · ${age(item.unseenSince, now)}`;

      return sessionStateLabel[item.state];
    case "lead":
      return `${item.accepted}/${item.total} accepted`;
    case "place":
      if (item.placeId.startsWith(`${SCHEDULE_PLACE}:`))
        return item.aliases.includes(PAUSED_ALIAS) ? PAUSED_ALIAS : (item.aliases[1] ?? "");

      return item.aliases.includes(UNPINNED_ALIAS) ? UNPINNED_ALIAS : "";
    case "action":
    case "dead-end":
      return "";
    case "desktop-only":
      return "Desktop App only";
  }
};

/** A row the user must act on carries its meta in the needs-you tone. */
export const metaTone = (item: MissionItem): "needs-you" | "failed" | "subtle" => {
  if (item.kind !== "session" || item.needsYou === null) return "subtle";

  return item.needsYou === "failed" ? "failed" : "needs-you";
};
