/**
 * Times the requests Claude Code sends Polaris's in-process MCP servers: when it asked, from
 * the query's start, and how long the server took to answer. Claude Code holds `init`, and so
 * a session's first prompt, until every one of them has listed its tools (ENG-1336).
 */
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js";

export interface SdkRequestTiming {
  readonly server: string;
  readonly method: string;
  /** Milliseconds from the query's start to the request reaching the server. */
  readonly askedMs: number;
  /** Milliseconds the server took to answer it. */
  readonly answeredMs: number;
}

/** Wraps a connected transport so each answered request is reported once. */
const timeTransport = (
  server: string,
  transport: Transport,
  now: () => number,
  report: (timing: SdkRequestTiming) => void
) => {
  const pending = new Map<RequestId, { readonly method: string; readonly at: number }>();
  const receive = transport.onmessage;
  const send = transport.send.bind(transport);

  transport.onmessage = (message, extra) => {
    if (isJSONRPCRequest(message)) pending.set(message.id, { method: message.method, at: now() });
    receive?.(message, extra);
  };

  transport.send = (message, options) => {
    const answers =
      isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message) ? message.id : undefined;

    const asked = answers === undefined ? undefined : pending.get(answers);

    if (answers !== undefined && asked !== undefined) {
      pending.delete(answers);
      report({ server, method: asked.method, askedMs: asked.at, answeredMs: now() - asked.at });
    }

    return send(message, options);
  };
};

/**
 * Reports the timing of every request to each SDK server in `servers`, as the SDK connects it.
 * `now` is milliseconds since the query started.
 */
export const timeSdkServers = (
  servers: Options["mcpServers"],
  now: () => number,
  report: (timing: SdkRequestTiming) => void
) => {
  for (const [name, config] of Object.entries(servers ?? {})) {
    if (config.type !== "sdk" || !("instance" in config)) continue;
    const instance = config.instance;
    const connect = instance.connect.bind(instance);

    instance.connect = async (transport) => {
      await connect(transport);
      timeTransport(name, transport, now, report);
    };
  }
};
