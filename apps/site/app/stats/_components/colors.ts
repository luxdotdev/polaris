/**
 * /stats colours (Paper T3, T3b): a Model takes its lab's hue, a Harness its provider's; one more
 * group may take the neutral grey; Other and anything left is #3A3F55 (DESIGN.md, T3).
 */
export const OTHER = "Other";

export const OTHER_COLOUR = "#3A3F55";

export const GREY = "#8A93AD";

const LAB_HUES = new Map<string, ReadonlyArray<string>>([
  ["Anthropic", ["#D97757", "#E8B04A"]],
  ["OpenAI", ["#6FCBA0"]],
  ["Google", ["#7FA2F5"]],
]);

const HARNESS_LAB = new Map<string, string>([
  ["claude", "Anthropic"],
  ["codex", "OpenAI"],
  ["fx", "OpenAI"],
  ["antigravity", "Google"],
]);

/**
 * Colours for groups in rank order: each takes its first unused hue, then the grey once; the
 * rest have none (charts fold them into Other).
 */
export const assignColours = (
  ranked: ReadonlyArray<string>,
  huesOf: (group: string) => ReadonlyArray<string>
): ReadonlyMap<string, string> => {
  const used = new Set<string>();
  const out = new Map<string, string>([[OTHER, OTHER_COLOUR]]);

  for (const group of ranked) {
    if (group === OTHER) continue;
    const hue = [...huesOf(group), GREY].find((candidate) => !used.has(candidate));

    if (hue === undefined) continue;
    used.add(hue);
    out.set(group, hue);
  }

  return out;
};

export const labHues = (lab: string): ReadonlyArray<string> => LAB_HUES.get(lab) ?? [];

export const harnessHues = (harness: string): ReadonlyArray<string> =>
  labHues(HARNESS_LAB.get(harness) ?? "");
