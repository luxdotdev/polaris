/**
 * Mission Control's rows, built from the store across every Host: sessions (workers left out,
 * ENG-586), each Constellation's Lead, Workspaces, Hosts and the registry's places.
 */
import { isWorkerSession, type Schedule, type SessionState } from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import type { ViewId } from "../../../../shared/views.ts";
import { recentKey } from "../../../routes/selection.ts";
import { activeSessions, needsYou } from "../../../routes/topBar.ts";
import type { HostModel, SessionEntry } from "../../../store/hostModel.ts";
import type { ConstellationView } from "../../constellation/model/index.ts";
import { ruleWords } from "../../schedule/index.ts";
import { leadItem, workerSessionIds } from "../model/lead.ts";
import type {
  LeadItem,
  MissionItem,
  NeedsYouReason,
  PlaceItem,
  SessionItem,
} from "../model/types.ts";
import { PLACES, type PlaceRegistry, visiblePlaces } from "../places/index.ts";

export interface ItemSources {
  readonly hosts: ReadonlyArray<HostView>;
  readonly models: Readonly<Record<string, HostModel>>;
  readonly constellations: Readonly<Record<string, ReadonlyArray<ConstellationView>>>;
  readonly visibleViews: ReadonlyArray<ViewId>;
  readonly hostKey: string | null;
  readonly registry?: PlaceRegistry;
  /** Each Host's Schedules (features/schedule), found by message and rule. */
  readonly schedules?: Readonly<Record<string, ReadonlyArray<Schedule>>>;
  readonly now?: Date;
}

/** A Workspace or a Host is a place on one Host; its id says which, for `open.ts`. */
export const WORKSPACE_PLACE = "workspace";

export const HOST_PLACE = "host";

/** `schedule:<workspaceId>:<scheduleId>`: opens the New schedule page with it loaded. */
export const SCHEDULE_PLACE = "schedule";

/** A paused Schedule's alias and its meta lane's word. */
export const PAUSED_ALIAS = "paused";

/** A hidden Workspace's alias and its meta lane's word (DESIGN.md, Workspaces: hidden). */
export const HIDDEN_ALIAS = "hidden";

/** A pending request says which it is: a question, a Secret Request, or an approval. */
const requestReason = (entry: SessionEntry): NeedsYouReason | null => {
  const [request] = entry.pendingApprovals;

  if (request === undefined) return null;

  if (request.kind === "question") return "question";

  return request.kind === "secret" ? "secret" : "approval";
};

const reasonOf = (entry: SessionEntry): NeedsYouReason | null => {
  const request = requestReason(entry);

  if (request !== null) return request;

  if (entry.session.state === "needs-you") return "question";

  if (entry.session.state === "failed") return "failed";

  if (entry.session.state === "limited") return "limited";

  return null;
};

/** `SessionEntry.unseenSince` arrives with U (ENG-1356); older entries have none. */
const unseenOf = (entry: SessionEntry & { readonly unseenSince?: string | null }) =>
  entry.unseenSince ?? null;

const shown = (entry: SessionEntry): SessionState =>
  needsYou(entry) ? "needs-you" : entry.session.state;

const sessionItem = (host: HostView, model: HostModel, entry: SessionEntry): SessionItem => {
  const { session } = entry;
  const workspace = model.workspaces.get(session.workspaceId)?.name ?? "";

  return {
    kind: "session",
    id: recentKey("session", host.key, session.id),
    title: session.title || "Untitled session",
    aliases: [workspace, host.label, session.harness].filter((a) => a !== ""),
    hostKey: host.key,
    sessionId: session.id,
    workspaceId: session.workspaceId,
    harness: session.harness,
    state: shown(entry),
    needsYou: reasonOf(entry),
    unseenSince: unseenOf(entry),
    updatedAt: session.updatedAt,
  };
};

/** A hidden Workspace is found by "hidden" too, and says so in its detail lane. */
const workspaceItems = (host: HostView, model: HostModel): ReadonlyArray<PlaceItem> =>
  [...model.workspaces.values()].map((workspace) => ({
    kind: "place",
    id: recentKey("workspace", host.key, workspace.id),
    placeId: `${WORKSPACE_PLACE}:${workspace.id}`,
    title: workspace.name,
    aliases: workspace.hidden ? [host.label, "workspace", HIDDEN_ALIAS] : [host.label, "workspace"],
    hostKey: host.key,
  }));

const hostItem = (host: HostView): PlaceItem => ({
  kind: "place",
  id: `host\u0000${host.key}`,
  placeId: HOST_PLACE,
  title: host.label,
  aliases: [host.alias ?? "", "host", "machine"].filter((a) => a !== ""),
  hostKey: host.key,
});

/** Aliases: the Workspace, the rule's label and reading, "schedule", and "paused" when it is. */
const scheduleItems = (
  host: HostView,
  model: HostModel,
  schedules: ReadonlyArray<Schedule>,
  now: Date
): ReadonlyArray<PlaceItem> =>
  schedules.map((schedule) => {
    const words = ruleWords(schedule.rule, schedule.zone, now);
    const workspace = model.workspaces.get(schedule.workspaceId)?.name ?? "";

    return {
      kind: "place",
      id: `schedule\u0000${host.key}\u0000${schedule.id}`,
      placeId: `${SCHEDULE_PLACE}:${schedule.workspaceId}:${schedule.id}`,
      title: schedule.message.split("\n")[0]?.trim() || "Schedule",
      aliases: [
        workspace,
        words.label,
        words.reading,
        "schedule",
        ...(schedule.state === "paused" ? [PAUSED_ALIAS] : []),
      ],
      hostKey: host.key,
    };
  });

/** A worker, or a Task's session whose worktree setup ran before any Attempt held it (ENG-586). */
const isTaskSession = (entry: SessionEntry) =>
  isWorkerSession(entry.session) || entry.session.worktreeSetup != null;

const hostRows = (
  host: HostView,
  model: HostModel,
  views: ReadonlyArray<ConstellationView>,
  workers: ReadonlySet<string>,
  schedules: ReadonlyArray<PlaceItem>
): ReadonlyArray<MissionItem> => {
  const leads = views.flatMap((view) => leadItem(host.key, view, model.sessions) ?? []);
  const leading = new Set(leads.map((lead: LeadItem) => String(lead.sessionId)));

  const sessions = activeSessions(model)
    .filter((entry) => {
      const id = String(entry.session.id);

      return !isTaskSession(entry) && !workers.has(id) && !leading.has(id);
    })
    .map((entry) => sessionItem(host, model, entry));

  return [...leads, ...sessions, ...workspaceItems(host, model), ...schedules, hostItem(host)];
};

/** Every row Mission Control can show, before sections or ranking pick and order them. */
export const missionItems = (sources: ItemSources): ReadonlyArray<MissionItem> => {
  const registry = sources.registry ?? PLACES;
  const allViews = Object.values(sources.constellations).flat();
  const workers = workerSessionIds(allViews);

  const hosts = sources.hosts.flatMap((host) => {
    const model = sources.models[host.key];

    // Offline or not yet loaded: no sessions to list, but the Host stays reachable.
    if (model === undefined) return [hostItem(host)];

    const schedules = scheduleItems(
      host,
      model,
      sources.schedules?.[host.key] ?? [],
      sources.now ?? new Date()
    );

    return hostRows(host, model, sources.constellations[host.key] ?? [], workers, schedules);
  });

  const places = visiblePlaces(registry, {
    visibleViews: sources.visibleViews,
    hostKey: sources.hostKey,
  }).map((place): PlaceItem => ({
    kind: "place",
    id: `place\u0000${place.id}`,
    placeId: place.id,
    title: place.name,
    aliases: place.aliases,
    hostKey: null,
  }));

  return [...hosts, ...places];
};
