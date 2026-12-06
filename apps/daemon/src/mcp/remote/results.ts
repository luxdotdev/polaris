/**
 * The Remote binding's results and findings (apps/gateway/README.md, "Errors"): every result
 * is at most `REMOTE_TOOL_TEXT_MAX` characters and ends in a `Next:` line; an error's text holds
 * each finding as `code: message` and its `Fix:`, then who acts next.
 */
import {
  remoteErrorNext,
  type RemoteFixer,
  REMOTE_TOOL_TEXT_MAX,
  type RemoteFinding,
  type RemoteSessionRef,
  RemoteToolResult,
} from "@polaris/protocol";

export const finding = (code: string, message: string, fix: string): RemoteFinding => ({
  code,
  message,
  fix,
});

/** `body` cut to fit before `next`, which is always kept whole. */
const fitted = (body: string, next: string) => {
  const room = REMOTE_TOOL_TEXT_MAX - next.length - 1;

  if (body.length <= room) return `${body}\n${next}`;
  const cut = "\n… (cut to fit)";

  return `${body.slice(0, Math.max(0, room - cut.length))}${cut}\n${next}`;
};

export const ok = (body: string, next: string, session: RemoteSessionRef | null, pending = false) =>
  new RemoteToolResult({
    text: fitted(body, `Next: ${next}`),
    isError: false,
    findings: [],
    session,
    pending,
  });

export const failed = (
  findings: ReadonlyArray<RemoteFinding>,
  session: RemoteSessionRef | null,
  by: RemoteFixer = "agent"
) =>
  new RemoteToolResult({
    text: fitted(
      findings.map((one) => `${one.code}: ${one.message}\nFix: ${one.fix}`).join("\n"),
      remoteErrorNext(by)
    ),
    isError: true,
    findings: [...findings],
    session,
    pending: false,
  });

export const fail = (
  code: string,
  message: string,
  fix: string,
  session: RemoteSessionRef | null = null,
  by: RemoteFixer = "agent"
) => failed([finding(code, message, fix)], session, by);

/** The tool exists in a newer contract than this Host's (`E-HOST-OUTDATED`). */
export const outdated = (hostName: string, version: string, tool: string) =>
  fail(
    "E-HOST-OUTDATED",
    `${hostName} runs Polaris ${version}, which has no ${tool} tool`,
    "The user updates Polaris on that host.",
    null,
    "user"
  );

/** What only the user may do on this Host, whatever the Grant (ADR 0100, 0124). */
export const USER_ONLY =
  "Answering approvals, secrets, settings and Host Settings stay with the user; no Remote Agent tool reaches them.";
