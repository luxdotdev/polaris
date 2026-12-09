// ADR 0128: publish only public CLI labels, never arbitrary output.
export const AGY_GROUPS: ReadonlySet<string> = new Set([
  "Gemini",
  "Gemini Models",
  "Gemini Pro",
  "Gemini Flash",
  "Claude",
  "Claude Models",
  "Claude and GPT Models",
  "Claude and GPT-OSS Models",
]);

// Public provider IDs from CodexBar 0.60.5's `usage --help`, plus older spellings.
export const CODEXBAR_PROVIDERS: ReadonlySet<string> = new Set(
  `codex openai azure-openai claude clinepass cursor opencode opencodego alibaba-coding-plan
    alibaba-token-plan qwen-cloud factory fireworks gemini antigravity copilot devin zai z-ai minimax
    manus kimi kilo kiro vertexai augment jetbrains moonshot amp t3chat ollama synthetic openrouter
    elevenlabs warp windsurf zed perplexity mimo doubao sakana abacusai mistral deepseek deepinfra
    codebuff crof venice commandcode qoder stepfun bedrock grok groqcloud llmproxy litellm deepgram
    poe chutes neuralwatt clawrouter longcat sub2api wayfinder zenmux aiand zoommate xai notion ibmbob`.split(
    /\s+/
  )
);

export const PLANS: ReadonlySet<string> = new Set([
  "Free",
  "Go",
  "Plus",
  "Pro",
  "Max",
  "Team",
  "Business",
  "Enterprise",
  "Ultra",
  "free",
  "plus",
  "pro",
  "max",
  "team",
  "business",
  "enterprise",
  "ultra",
  "Claude Free",
  "Claude Pro",
  "Claude Max",
  "Claude Max 5x",
  "Claude Max 20x",
  "Claude Team",
  "Claude Enterprise",
  "ChatGPT Go",
  "ChatGPT Plus",
  "ChatGPT Pro",
  "ChatGPT Business",
  "ChatGPT Enterprise",
  "Google AI Pro",
  "Google AI Ultra",
  "API key",
]);

export const canonicalPlanName = (provider: string, plan: string): string =>
  provider === "claude" && (plan === "Ultra" || plan === "Claude Max 20x") ? "ultra" : plan;

export const EXTRA_WINDOWS: ReadonlySet<string> = new Set([
  "Fable",
  "Opus",
  "Sonnet",
  "Haiku",
  "Spark",
  "fable",
  "opus",
  "sonnet",
  "haiku",
  "spark",
  "claude-weekly-scoped-fable",
  "claude-weekly-scoped-opus",
  "claude-weekly-scoped-sonnet",
]);

export const EXTRA_TITLES: ReadonlySet<string> = new Set([
  ...EXTRA_WINDOWS,
  "Fable only",
  "Opus only",
  "Sonnet only",
  "Haiku only",
  "Spark only",
]);
