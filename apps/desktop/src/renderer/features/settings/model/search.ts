/** Settings' nav search: the sections a query finds, best match first (DESIGN.md, Settings). */
import type { SettingsSection } from "../../../routes/selection.ts";
import { wordScore } from "../../mission-control/model/ranking.ts";
import {
  type PlaceRegistry,
  placesOfKind,
  sectionEnabled,
} from "../../mission-control/places/index.ts";
import { settingTitles } from "./settingTitles.ts";

export interface SettingsMatch {
  readonly section: SettingsSection;
  readonly name: string;
  /** The setting on the page that holds the whole query; null when the name or a keyword matched. */
  readonly setting: string | null;
}

const SETTING_WEIGHT = 0.8;

const KEYWORD_WEIGHT = 0.6;

/** Every place carries this alias, so it would match every section. */
const SHARED_ALIAS = "settings";

const words = (query: string) => query.split(/\s+/).filter((word) => word !== "");

/** Curly apostrophes, as macOS types them, match the titles' straight ones. */
const normalized = (query: string) => query.trim().replaceAll("’", "'");

const best = (word: string, texts: ReadonlyArray<string>) =>
  texts.reduce((top, text) => Math.max(top, wordScore(word, text, false) ?? 0), 0);

/** The sum over the words of each one's best score; null when a word matches nothing. */
const total = (query: ReadonlyArray<string>, score: (word: string) => number): number | null => {
  const scores = query.map(score);

  return scores.includes(0) ? null : scores.reduce((sum, s) => sum + s, 0);
};

const bestSetting = (query: ReadonlyArray<string>, settings: ReadonlyArray<string>) =>
  settings
    .flatMap((title) => {
      const score = total(query, (word) => best(word, [title]));

      return score === null ? [] : [{ title, score }];
    })
    .toSorted((a, b) => b.score - a.score)[0]?.title ?? null;

export const searchSettings = (
  registry: PlaceRegistry,
  text: string
): ReadonlyArray<SettingsMatch> => {
  const query = words(normalized(text));

  if (query.length === 0) return [];

  return placesOfKind(registry, "settings")
    .flatMap((place) => {
      if (place.target.kind !== "settings" || !sectionEnabled(place.target.section)) return [];

      const { section } = place.target;
      const settings = settingTitles(section);
      const keywords = place.aliases.filter((alias) => alias !== SHARED_ALIAS);

      const score = total(query, (word) =>
        Math.max(
          best(word, [place.name]),
          best(word, settings) * SETTING_WEIGHT,
          best(word, keywords) * KEYWORD_WEIGHT
        )
      );

      if (score === null) return [];

      const named = total(query, (word) => best(word, [place.name])) !== null;
      const setting = named ? null : bestSetting(query, settings);

      return [{ score, match: { section, name: place.name, setting } }];
    })
    .toSorted((a, b) => b.score - a.score)
    .map(({ match }) => match);
};
