/** Synthetic rows for the model's tests. */
import { ConstellationId, SessionId, TaskId, WorkspaceId } from "@polaris/protocol";
import type { LeadItem, PlaceItem, ReviewItem, SessionItem } from "./types.ts";

export const NOW = Date.parse("2026-12-08T12:00:00Z");

export const HOUR = 60 * 60 * 1000;

export const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

export const session = (id: string, patch: Partial<SessionItem> = {}): SessionItem => ({
  kind: "session",
  id: `session:${id}`,
  title: id,
  aliases: [],
  hostKey: "studio",
  sessionId: SessionId.make(id),
  workspaceId: WorkspaceId.make("orchard"),
  harness: "claude-code",
  state: "idle",
  needsYou: null,
  unseenSince: null,
  updatedAt: iso(HOUR),
  ...patch,
});

export const place = (id: string, title = id, aliases: ReadonlyArray<string> = []): PlaceItem => ({
  kind: "place",
  id: `place:${id}`,
  title,
  aliases,
  placeId: id,
  hostKey: null,
});

/** A file of the open Review. */
export const reviewFile = (path: string): ReviewItem => ({
  kind: "review",
  id: `review:file:${path}`,
  placeId: `review:file:${path}`,
  title: path.slice(path.lastIndexOf("/") + 1),
  aliases: [path],
  target: {
    kind: "file",
    subject: { kind: "session", hostKey: "studio", sessionId: SessionId.make("s1") },
    path,
  },
});

export const lead = (id: string, asks = 0): LeadItem => ({
  kind: "lead",
  id: `lead:${id}`,
  title: id,
  aliases: [],
  hostKey: "studio",
  sessionId: SessionId.make(id),
  constellationId: ConstellationId.make(`c-${id}`),
  workers: 3,
  accepted: 1,
  total: 3,
  needsYou: Array.from({ length: asks }, (_, n) => ({
    sessionId: SessionId.make(`${id}-w${n}`),
    taskId: TaskId.make(`T${n}`),
    title: `task ${n}`,
    ask: "asks" as const,
  })),
});

export const ids = (items: ReadonlyArray<{ readonly id: string }>) => items.map((i) => i.id);
