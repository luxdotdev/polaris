import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

/** The SDK queues this document without starting a Turn or echoing it as human input. */
export const startupMemoryDocument = (markdown: string): SDKUserMessage => ({
  type: "user",
  message: {
    role: "user",
    content: [
      {
        type: "document",
        title: "Polaris Shared Memory startup brief",
        source: { type: "text", media_type: "text/plain", data: markdown },
      },
    ],
  },
  parent_tool_use_id: null,
  isSynthetic: true,
  shouldQuery: false,
  origin: { kind: "unclassified" },
});
