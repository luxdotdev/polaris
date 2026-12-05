/** "Open in terminal": the Harness's own terminal UI for a session that is In Terminal. */
import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { NotFound } from "./errors.ts";
import { SessionId } from "./ids.ts";

/** How to launch a Harness's own terminal UI for a session that is In Terminal. */
export class TerminalLaunch extends Schema.Class<TerminalLaunch>("TerminalLaunch")({
  /** Pass to `terminal.open` as `argv`. */
  argv: Schema.Array(Schema.String),
  /** The session's working directory; pass to `terminal.open` as `cwd`. */
  cwd: Schema.String,
  /** Variables to set on top of the login environment; often empty. */
  env: Schema.Record(Schema.String, Schema.String),
}) {}

/**
 * The terminal UI command for "Open in terminal". Null until the session is
 * In Terminal and the Harness has produced its command (shortly after the
 * `OpenInTerminal` ack), and again after `ReturnFromTerminal`.
 */
export const SessionTerminalCommand = Rpc.make("session.terminalCommand", {
  payload: { sessionId: SessionId },
  success: Schema.NullOr(TerminalLaunch),
  error: NotFound,
});
