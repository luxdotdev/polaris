/** How /stats groups and names Models and Harnesses (ENG-1390). */
import { canonicalModelId, harnessEntry } from "@polaris/protocol";
import { CUSTOM_CATALOGUE_VALUE } from "@polaris/telemetry";

/** The bucket every grouping folds into below the privacy floor, and where `custom` goes. */
export const OTHER = "Other";

/** The Model a usage row counts toward: effort and fast mode are the same Model. */
export const modelKey = (raw: string): string => {
  if (raw === CUSTOM_CATALOGUE_VALUE) return OTHER;
  const canonical = canonicalModelId(raw);

  return canonical.endsWith("-fast") ? canonical.slice(0, -"-fast".length) : canonical;
};

const CLAUDE = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?$/;

const GPT = /^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/;

const title = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** A Model's display name: "Opus 5.5", "GPT-6.2 Sol", "Gemini 4 Neon". */
export const modelName = (key: string): string => {
  if (key === OTHER) return OTHER;
  const claude = CLAUDE.exec(key);

  if (claude !== null) {
    const [, family = "", major = "", minor] = claude;

    return `${title(family)} ${minor === undefined ? major : `${major}.${minor}`}`;
  }

  const gpt = GPT.exec(key);

  if (gpt !== null) {
    const [, version = "", rest] = gpt;
    const suffix = rest === undefined ? "" : ` ${rest.split("-").map(title).join(" ")}`;

    return `GPT-${version}${suffix}`;
  }

  return key.split("-").map(title).join(" ");
};

/** A Harness's product name from `HARNESS_CATALOGUE`; `custom` and unknown kinds are Other. */
export const harnessName = (kind: string): string => harnessEntry(kind)?.name ?? OTHER;
