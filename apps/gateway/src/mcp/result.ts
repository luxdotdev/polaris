/**
 * A tool's MCP result (README: Errors): text that ends in `Next:`, `isError` and
 * `structuredContent`. A Host's `RemoteToolResult` passes through unchanged.
 */
import {
  RemoteFinding,
  type RemoteHostSummary,
  type RemoteSessionRef,
  REMOTE_TOOL_TEXT_MAX,
  type RemoteToolResult,
} from "@polaris/protocol";
import { Option, Schema } from "effect";

/** `hosts`' structured answer. */
export type HostsContent = {
  readonly hosts: ReadonlyArray<{
    readonly name: string;
    readonly online: boolean;
    readonly lastSeenAt: string | null;
    readonly summary: RemoteHostSummary | null;
  }>;
};

/** `delegate`'s and `session`'s, as the Host answered. */
export type SessionContent = {
  readonly host: string;
  readonly session: RemoteSessionRef | null;
  readonly pending: boolean;
};

export type FindingsContent = { readonly findings: ReadonlyArray<RemoteFinding> };

export type ToolResult = {
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
  readonly isError?: true;
  readonly structuredContent: HostsContent | SessionContent | FindingsContent;
};

const capped = (text: string) =>
  text.length <= REMOTE_TOOL_TEXT_MAX ? text : `${text.slice(0, REMOTE_TOOL_TEXT_MAX - 1)}…`;

export const success = (
  text: string,
  structuredContent: HostsContent | SessionContent
): ToolResult => ({
  content: [{ type: "text", text: capped(text) }],
  structuredContent,
});

/** One or more findings, each with its fix; the outcome logged is the first code. */
export const failure = (findings: ReadonlyArray<RemoteFinding>): ToolResult => ({
  content: [
    {
      type: "text",
      text: capped(
        [
          ...findings.map((f) => `${f.code}: ${f.message}\nFix: ${f.fix}`),
          "Next: apply the fix, then call again.",
        ].join("\n")
      ),
    },
  ],
  isError: true,
  structuredContent: { findings },
});

export const finding = (code: string, message: string, fix: string): RemoteFinding => ({
  code,
  message,
  fix,
});

/** The Host's own answer, as it wrote it. */
export const fromHost = (host: string, result: RemoteToolResult): ToolResult =>
  result.isError
    ? {
        content: [{ type: "text", text: capped(result.text) }],
        isError: true,
        structuredContent: { findings: result.findings },
      }
    : success(result.text, { host, session: result.session, pending: result.pending });

const Failed = Schema.Struct({ findings: Schema.NonEmptyArray(RemoteFinding) });

const decodeFailed = Schema.decodeUnknownOption(Failed);

/** What `gateway.request` logs as the outcome: `ok`, or the first finding's code. */
export const outcomeOf = (result: ToolResult): string =>
  result.isError === true
    ? Option.match(decodeFailed(result.structuredContent), {
        onNone: () => "error",
        onSome: ({ findings }) => findings[0].code,
      })
    : "ok";
