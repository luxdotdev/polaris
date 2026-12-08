import type { DaybreakTurnStart } from "./daybreak.ts";

/** Codex >= 0.154: an experimental context item, separate from turn/start input. */
export const startupAdditionalContext = (value: string) => {
  let suffix = 0;
  let key = "polaris_shared_memory";

  // Older Codex renders this key as the boundary of a contextual user message.
  while (value.includes(`</external_${key}>`)) key = `polaris_shared_memory_${++suffix}`;

  return { additionalContext: { [key]: { kind: "untrusted" as const, value } } };
};

export const withStartupMemory = (params: DaybreakTurnStart, markdown: string | undefined) =>
  markdown === undefined ? params : { ...params, ...startupAdditionalContext(markdown) };
