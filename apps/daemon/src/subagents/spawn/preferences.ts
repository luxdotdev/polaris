import { HarnessKind, setting } from "@polaris/protocol";
import { Schema } from "effect";

export const SUBAGENT_HARNESSES_KEY = "subagents.harnesses";

const defaults = { gpt: "fx", gemini: "antigravity", claude: "claude" };

export const SubagentHarnesses = setting(Schema.Record(Schema.String, HarnessKind), {
  description:
    "Preferred harness by model id or family for Polaris subagents. An explicit harness in a call overrides this preference.",
  default: defaults,
  userOnly: true,
});

export const modelKey = (name: string) => name.trim().toLowerCase();

const families = [
  { family: "gpt", words: /\b(?:gpt|openai|sol|astra|daybreak)\b/ },
  { family: "gemini", words: /\b(?:gemini|google|neon)\b/ },
  { family: "claude", words: /\b(?:claude|anthropic|opus|sonnet|haiku|fable|mythos)\b/ },
];

export const preferredHarness = (
  model: string,
  settings: typeof SubagentHarnesses.Type,
  baseId?: string
): HarnessKind | undefined => {
  const key = modelKey(model);
  const family = families.find(({ words }) => words.test(key))?.family;
  const lookup = (name: string) => (Object.hasOwn(settings, name) ? settings[name] : undefined);

  return (
    lookup(key) ??
    (baseId === undefined ? undefined : lookup(baseId)) ??
    (family === undefined ? undefined : lookup(family))
  );
};
