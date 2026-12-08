import { Effect } from "effect";
import type { startupMemory } from "../sharedMemoryBrief.ts";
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

/** Stable app-server releases with the explicitly untrusted additionalContext field. */
export const supportsCodexStartupMemory = (version: string | null): boolean =>
  version !== null && Bun.semver.satisfies(version, ">=0.154.0");

const noStartupMemory = { enabled: false, take: () => Effect.succeed(undefined) };

/** The responding app-server can be older than the binary on PATH. Preserve prerelease suffixes. */
export const memoryForCodexServer = (
  candidate: ReturnType<typeof startupMemory>,
  userAgent: string
) => {
  const version = userAgent.match(/^[^/\s]+\/(\d+\.\d+\.\d+\S*)/)?.[1] ?? null;

  return supportsCodexStartupMemory(version) ? candidate : noStartupMemory;
};
