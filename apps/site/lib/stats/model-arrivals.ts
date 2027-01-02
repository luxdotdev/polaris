import type { CatalogueModelId } from "@polaris/protocol";

/** Known UTC release days, not first observed usage. Dates from the originating providers' models.dev entries. */
export const MODEL_ARRIVAL_DAYS = {
  "grok-4.7": "2026-09-21",
  "claude-opus-5-5": "2026-09-22",
  "gpt-6-luna": "2026-09-22",
  "gpt-6-sol": "2026-09-22",
  "claude-sonnet-5-5": "2026-09-28",
  "gpt-6.1-sol": "2026-09-29",
  "mistral-large-4": "2026-10-05",
  "claude-haiku-5-5": "2026-10-07",
  "gemini-4-argon": "2026-10-13",
  "deepseek-v4-flash": "2026-10-17",
  "kimi-k3.1-pro": "2026-10-23",
  "gpt-6.1-terra": "2026-10-26",
  "claude-fable-5-2": "2026-11-09",
  "gemini-4-carbon": "2026-11-10",
  "gemini-4-hydrogen": "2026-11-12",
  "gpt-6.2-astra": "2026-11-17",
  "gpt-6.2-sol": "2026-11-17",
  "gemini-4-neon": "2026-11-18",
  "glm-5.4": "2026-11-23",
  "gpt-6.3-astra": "2026-12-11",
  "deepseek-v4.1-flash": "2026-12-14",
  "gemini-helium": "2026-12-18",
  "claude-opus-5-6": "2026-12-21",
  "claude-sonnet-5-6": "2026-12-21",
} as const satisfies Partial<Record<CatalogueModelId, string>>;
