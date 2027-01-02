/** Which Models models.dev has that the catalogue lacks, and the source edits that add them (ADR 0172). */
import { canonicalModelId, isCatalogueModel } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { labOf } from "../../lib/stats/labs";

const DAY_MS = 86_400_000;

/** Older gaps were left out on purpose, so only recent releases count. */
const RECENT_DAYS = 45;

/** The models.dev provider that lists what each Harness offers. */
const PROVIDERS = [
  ["anthropic", "claude"],
  ["openai", "codex"],
  ["opencode", "opencode"],
  ["github-copilot", "copilot"],
] as const;

/** Variants of a Model that are not Models of their own here. */
const VARIANT = /-(?:free|fast|healthcare|preview|latest|alpha|beta)$/;

// These go into source code, so an id or a day of any other shape is dropped.
const Listed = Schema.Struct({
  id: Schema.String.check(
    Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/),
    Schema.isMaxLength(64)
  ),
  release_date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
  tool_call: Schema.Literal(true),
  status: Schema.optionalKey(Schema.Undefined),
});

const decodeListed = Schema.decodeUnknownOption(Listed);

const decodeProviders = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Struct({ models: Schema.Record(Schema.String, Schema.Unknown) })
    )
  )
);

export interface NewModel {
  readonly id: string;
  readonly released: string;
  readonly lab: string;
  readonly harnesses: ReadonlyArray<(typeof PROVIDERS)[number][1]>;
}

export const newModels = (modelsDev: string, now: number): ReadonlyArray<NewModel> => {
  const providers = decodeProviders(modelsDev);
  const since = new Date(now - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10);
  const found = new Map<string, NewModel>();

  for (const [provider, harness] of PROVIDERS) {
    for (const entry of Object.values(providers[provider]?.models ?? {})) {
      const listed = Option.getOrNull(decodeListed(entry));

      if (listed === null || listed.release_date < since) continue;
      const id = canonicalModelId(listed.id);
      const lab = labOf(id);

      if (lab === null || VARIANT.test(id) || isCatalogueModel(id)) continue;
      const known = found.get(id);

      found.set(id, {
        id,
        lab,
        released: known?.released ?? listed.release_date,
        harnesses: [...new Set([...(known?.harnesses ?? []), harness])],
      });
    }
  }

  return [...found.values()].sort((a, b) => a.released.localeCompare(b.released));
};

const insertAfter = (source: string, anchor: string, line: string) => {
  const at = source.indexOf(anchor);

  if (at === -1) throw new Error(`No "${anchor.trim()}" to add a Model after.`);
  const end = at + anchor.length;

  return source.slice(0, end) + line + source.slice(end);
};

export const addToCatalogue = (source: string, models: ReadonlyArray<NewModel>) =>
  models.reduce(
    (text, { id, harnesses }) =>
      harnesses.reduce(
        (next, harness) => insertAfter(next, `\n  ${harness}: [\n`, `    "${id}",\n`),
        text
      ),
    source
  );

export const addToLabs = (source: string, models: ReadonlyArray<NewModel>) =>
  models.reduce(
    (text, { id, lab }) =>
      insertAfter(text, "export const CATALOGUE_LABS = {\n", `  "${id}": "${lab}",\n`),
    source
  );

const ARRIVAL = /^ {2}"[^"]+": "(\d{4}-\d{2}-\d{2})",$/;

/** Keeps the arrivals in order of day. */
export const addToArrivals = (source: string, models: ReadonlyArray<NewModel>) => {
  const lines = source.split("\n");

  for (const { id, released } of models) {
    const last = lines.findLastIndex((line) => (ARRIVAL.exec(line)?.[1] ?? "9") <= released);

    if (last === -1) throw new Error("No earlier arrival to add a Model after.");
    lines.splice(last + 1, 0, `  "${id}": "${released}",`);
  }

  return lines.join("\n");
};

/** The pull request's text, with what a person still has to decide. */
export const describeModels = (models: ReadonlyArray<NewModel>) =>
  [
    "models.dev lists Models the catalogue lacks, so Product Telemetry reports them as `custom`.",
    "",
    "| Model | Lab | Released | Added to |",
    "|---|---|---|---|",
    ...models.map((m) => `| \`${m.id}\` | ${m.lab} | ${m.released} | ${m.harnesses.join(", ")} |`),
    "",
    "Before merging, check that:",
    "- each one is a Model of its own, not a variant;",
    "- a Claude or GPT Model that takes security work is in `SECURITY_MODELS` (`apps/daemon/src/harness/modelAccess.ts`).",
    "",
    "Merging deploys the site, which then serves the new list to Hosts (ADR 0172).",
  ].join("\n");
