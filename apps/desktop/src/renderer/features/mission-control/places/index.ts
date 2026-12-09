/**
 * The registry of places (ADR 0141): every view, Settings section, Review tab and deep link
 * target, each with an id, a name, aliases, when it is visible and how it opens. Mission Control,
 * the sidebar's Settings list and `routes/deepLink.ts` read it. Owned by R (ENG-1355); stubs.
 */
import type { DeepLink } from "../../../../shared/deepLink.ts";
import type { ViewId } from "../../../../shared/views.ts";
import type { SettingsSection } from "../../../routes/selection.ts";

export type PlaceKind = "view" | "settings" | "review-tab" | "deep-link";

/** Stable across releases: frecency and Recent store it. */
export type PlaceId = string;

/** How a place opens; R maps each onto the shell's navigation actions. */
export type PlaceTarget =
  | { readonly kind: "view"; readonly view: ViewId }
  | { readonly kind: "settings"; readonly section: SettingsSection }
  | { readonly kind: "review-tab"; readonly tab: string }
  | { readonly kind: "deep-link"; readonly link: DeepLink };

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
}

export interface PlaceRegistry {
  readonly places: ReadonlyArray<Place>;
}

/** Every place, in display order within each kind. */
export const PLACES: PlaceRegistry = { places: [] };

export const placeById = (_registry: PlaceRegistry, _id: PlaceId): Place | null => null;

export const placesOfKind = (
  _registry: PlaceRegistry,
  _kind: PlaceKind
): ReadonlyArray<Place> => [];

/** The place a deep link opens; null when no place matches. */
export const placeForDeepLink = (_registry: PlaceRegistry, _link: DeepLink): Place | null => null;

export const visiblePlaces = (
  _registry: PlaceRegistry,
  _context: PlaceContext
): ReadonlyArray<Place> => [];
