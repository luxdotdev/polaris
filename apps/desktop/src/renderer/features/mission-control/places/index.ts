/**
 * The registry of places (ADR 0141): every view, Settings section, Review tab and deep link
 * target, each with an id, a name, aliases, when it is visible and how it opens. Mission Control,
 * the sidebar's Settings list and `routes/deepLink.ts` read it. What Review holds now (pull
 * requests, files, findings) is its Review kind, built by `review.ts`.
 */
import type { ClientCapability } from "../../../../shared/api.ts";
import type { DeepLink } from "../../../../shared/deepLink.ts";
import { VIEW_IDS, type ViewId } from "../../../../shared/views.ts";
import { hasClientCapability } from "../../bridge.ts";
import type { SettingsSection } from "../../../routes/selection.ts";
import { PULL_TABS, TAB_LABELS, type TabId } from "../../review/overview/model/tabs.ts";
import { SECTION_GROUPS, sectionInfo } from "../../settings/model/sections.ts";
import { VIEW_COPY, viewOffered } from "../../settings/model/views.ts";
import type { ReviewTarget } from "./review.ts";

export type PlaceKind = "view" | "settings" | "review-tab" | "review" | "deep-link";

/** Stable across releases: frecency and Recent store it. */
export type PlaceId = string;

export type DeepLinkTarget = DeepLink["target"];

/** How a place opens; a deep link names its target, whose ids come with the link. */
export type PlaceTarget =
  | { readonly kind: "view"; readonly view: ViewId }
  | { readonly kind: "settings"; readonly section: SettingsSection }
  | { readonly kind: "review-tab"; readonly tab: TabId }
  | ReviewTarget
  | { readonly kind: "deep-link"; readonly target: DeepLinkTarget };

/** What decides whether a place is shown now. */
export interface PlaceContext {
  readonly visibleViews: ReadonlyArray<ViewId>;
  readonly hostKey: string | null;
}

export interface Place {
  readonly id: PlaceId;
  readonly kind: PlaceKind;
  /** Product copy, sentence case. */
  readonly name: string;
  readonly aliases: ReadonlyArray<string>;
  readonly target: PlaceTarget;
  readonly visible: (context: PlaceContext) => boolean;
  /** The Settings nav's group heading; null for places outside a group (About sits in the foot). */
  readonly group: string | null;
  /** A deep link's message when its Host doesn't connect in time. */
  readonly unreachable?: string;
}

export interface PlaceRegistry {
  readonly places: ReadonlyArray<Place>;
}

const never = () => false;

const uniq = (words: ReadonlyArray<string>, name: string) =>
  [...new Set(words)].filter((w) => w.toLowerCase() !== name.toLowerCase());

const SECTION_CAPABILITY: Partial<Readonly<Record<SettingsSection, ClientCapability>>> = {
  account: "accounts",
  devices: "accounts",
  editor: "editor",
  workspaces: "editor",
  terminal: "terminal",
  hosts: "machines",
  github: "github",
  // Their RPCs are Desktop App only (ENG-1705).
  traces: "localHostRpcs",
  memory: "localHostRpcs",
  constellations: "localHostRpcs",
  usage: "localHostRpcs",
  attachments: "localHostRpcs",
  extensions: "localHostRpcs",
  voice: "localHostRpcs",
  reviewer: "localHostRpcs",
};

/** A section the Web App leaves to the Desktop App: its deep link says so instead of landing on About. */
export const sectionInDesktopApp = (section: SettingsSection): boolean =>
  SECTION_CAPABILITY[section] === "localHostRpcs" && !hasClientCapability("localHostRpcs");

/** Whether this Client offers a Settings section; the Web App hides main-only ones. */
export const sectionEnabled = (section: SettingsSection): boolean => {
  const cap = SECTION_CAPABILITY[section];

  return cap === undefined || hasClientCapability(cap);
};

const viewPlaces = (): ReadonlyArray<Place> =>
  VIEW_IDS.map((view) => ({
    id: `view.${view}`,
    kind: "view",
    name: VIEW_COPY[view].name,
    aliases: uniq([VIEW_COPY[view].label, view], VIEW_COPY[view].name),
    target: { kind: "view", view },
    visible: (context) => viewOffered(view) && context.visibleViews.includes(view),
    group: null,
  }));

const settingsPlace = (section: SettingsSection, group: string | null): Place => {
  const info = sectionInfo(section);

  return {
    id: `settings.${section}`,
    kind: "settings",
    name: info.title,
    aliases: uniq(["settings", ...info.keywords], info.title),
    target: { kind: "settings", section },
    visible: () => sectionEnabled(section),
    group,
  };
};

const settingsPlaces = (): ReadonlyArray<Place> => [
  ...SECTION_GROUPS.flatMap((g) => g.sections.map((s) => settingsPlace(s, g.title))),
  settingsPlace("about", null),
];

const reviewTabPlaces = (): ReadonlyArray<Place> =>
  PULL_TABS.map((tab) => ({
    id: `review.${tab}`,
    kind: "review-tab",
    name: TAB_LABELS[tab],
    aliases: uniq(["review", tab], TAB_LABELS[tab]),
    target: { kind: "review-tab", tab },
    visible: (context) => context.visibleViews.includes("review"),
    group: null,
  }));

/** Deep links carry their ids, so Mission Control never lists them; they route OS links. */
const DEEP_LINKS: Readonly<Record<DeepLinkTarget, Pick<Place, "name" | "unreachable">>> = {
  docs: { name: "Docs page", unreachable: "Connect a host to ask about the docs" },
  session: { name: "Agent session", unreachable: "Connect the host to open this link" },
  workspace: { name: "Workspace", unreachable: "Connect the host to open this link" },
};

const deepLinkPlaces = (): ReadonlyArray<Place> =>
  // SAFETY: the keys of a Record<DeepLinkTarget, …> are exactly the DeepLinkTarget values.
  (Object.keys(DEEP_LINKS) as ReadonlyArray<DeepLinkTarget>).map((target) => ({
    id: `link.${target}`,
    kind: "deep-link",
    ...DEEP_LINKS[target],
    aliases: [],
    target: { kind: "deep-link", target },
    visible: never,
    group: null,
  }));

/** Every place, in display order within each kind. */
export const PLACES: PlaceRegistry = {
  places: [...viewPlaces(), ...settingsPlaces(), ...reviewTabPlaces(), ...deepLinkPlaces()],
};

export const placeById = (registry: PlaceRegistry, id: PlaceId): Place | null =>
  registry.places.find((p) => p.id === id) ?? null;

export const placesOfKind = (registry: PlaceRegistry, kind: PlaceKind): ReadonlyArray<Place> =>
  registry.places.filter((p) => p.kind === kind);

/** A deep link's message when its target has no place: this version can't open it. */
export const NO_PLACE_FOR_LINK = "This link opens nothing in this version";

/** The place a deep link opens; null when no place matches. */
export const placeForDeepLink = (registry: PlaceRegistry, link: DeepLink): Place | null =>
  registry.places.find((p) => p.target.kind === "deep-link" && p.target.target === link.target) ??
  null;

export const visiblePlaces = (
  registry: PlaceRegistry,
  context: PlaceContext
): ReadonlyArray<Place> => registry.places.filter((p) => p.visible(context));

export interface SettingsNavGroup {
  readonly title: string;
  readonly sections: ReadonlyArray<SettingsSection>;
}

/** The sidebar's Settings list: its groups in order, and the sections outside them (About). */
export interface SettingsNav {
  readonly groups: ReadonlyArray<SettingsNavGroup>;
  readonly foot: ReadonlyArray<SettingsSection>;
}

export const settingsNav = (registry: PlaceRegistry): SettingsNav => {
  const groups: Array<{ title: string; sections: Array<SettingsSection> }> = [];
  const foot: Array<SettingsSection> = [];

  for (const place of placesOfKind(registry, "settings")) {
    if (place.target.kind !== "settings") continue;
    const section = place.target.section;

    if (!sectionEnabled(section)) continue;

    if (place.group === null) {
      foot.push(section);
      continue;
    }

    const group = groups.find((g) => g.title === place.group);

    if (group === undefined) groups.push({ title: place.group, sections: [section] });
    else group.sections.push(section);
  }

  return { groups, foot };
};
