/**
 * Which Harness kinds have an identity hue (DESIGN.md, Harness identity), keyed on the kind so a
 * hue shows before or without a catalogue entry. Any other kind takes the neutral tile.
 */
const HUE_SLUGS = new Map<string, string>([
  ["claude", "claude-code"],
  ["codex", "codex"],
  ["opencode", "opencode"],
  ["antigravity", "antigravity"],
  ["cursor", "cursor"],
  ["fx", "fx"],
  ["copilot", "copilot"],
  ["muse", "muse"],
]);

/** The hued kinds, in DESIGN.md's order. */
export const HUED_HARNESS_KINDS: ReadonlyArray<string> = [...HUE_SLUGS.keys()];

/** A kind's token slug ("claude" → "claude-code"), as tokens.css names it; null when unhued. */
export const harnessHueSlug = (kind: string): string | null => HUE_SLUGS.get(kind) ?? null;

/** A kind's colour token in the theme constants ("claude" → "harnessClaudeCode"); null when unhued. */
export const harnessHueToken = (kind: string): `harness${string}` | null => {
  const slug = harnessHueSlug(kind);

  if (slug === null) return null;

  return `harness${slug.replace(/(^|-)([a-z0-9])/g, (_, __: string, c: string) => c.toUpperCase())}`;
};
