/** The Host's terminal RPCs (via Bun.Terminal); the Desktop App groups them per Workspace. */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { NotFound, Unsupported } from "./errors.ts";
import { FileError } from "./files.ts";
import { BlobId, TerminalId } from "./ids.ts";
import { SHELL_NONCE_PATTERN } from "./shellIntegration.ts";

export const ShellIntegrationNonce = Schema.String.check(Schema.isPattern(SHELL_NONCE_PATTERN));

const shellIntegration = { shellIntegrationNonce: Schema.optionalKey(ShellIntegrationNonce) };

const attachMetadata = {
  ...shellIntegration,
  /** Raw PTY bytes of scrollback preceding live output on this attach (absent on older Daemons). */
  replayBytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
};

export const TerminalOpen = Rpc.make("terminal.open", {
  payload: {
    cwd: Schema.String,
    cols: Schema.Int,
    rows: Schema.Int,
    /** Command to run instead of the login shell, e.g. a Harness TUI for "Open in terminal". */
    argv: Schema.NullOr(Schema.Array(Schema.String)),
  },
  success: Schema.Struct({ terminalId: TerminalId, ...shellIntegration }),
  error: FileError,
});

/** Output bytes, base64 in JSON. The first Output carries Shell Integration metadata when known. */
export const TerminalAttach = Rpc.make("terminal.attach", {
  payload: { terminalId: TerminalId },
  success: Schema.TaggedUnion({
    Output: { data: Schema.Uint8ArrayFromBase64, ...attachMetadata },
    Exit: { code: Schema.NullOr(Schema.Int) },
  }),
  error: NotFound,
  stream: true,
});

/**
 * `terminal.attach` with the output as raw bytes instead of base64 in JSON
 * (capability `terminal.binary`). The first item names one long-lived blob
 * that carries all the output, scrollback first, as binary side-chunks; take
 * it as a stream (`takeStream`, idle timeout off). It ends when the output
 * does, and `Exit` follows. `Exit` can arrive before the blob's last chunks
 * (JSON frames are never queued behind blob chunks), so wait for the blob to
 * end before acting on it. Ending the stream stops the blob.
 */
export const TerminalAttachBinary = Rpc.make("terminal.attachBinary", {
  payload: { terminalId: TerminalId },
  success: Schema.TaggedUnion({
    Output: { blobId: BlobId, ...attachMetadata },
    Exit: { code: Schema.NullOr(Schema.Int) },
  }),
  error: NotFound,
  stream: true,
});

export const TerminalInput = Rpc.make("terminal.input", {
  payload: { terminalId: TerminalId, data: Schema.Uint8ArrayFromBase64 },
  error: NotFound,
});

export const TerminalResize = Rpc.make("terminal.resize", {
  payload: { terminalId: TerminalId, cols: Schema.Int, rows: Schema.Int },
  error: NotFound,
});

export const TerminalClose = Rpc.make("terminal.close", {
  payload: { terminalId: TerminalId },
  error: NotFound,
});

/** A terminal on the Host as `terminal.list` reports it. */
export const TerminalSummary = Schema.Struct({
  terminalId: TerminalId,
  cwd: Schema.String,
  /** What it runs; the login shell's argv when it was opened with none. */
  argv: Schema.Array(Schema.String),
  /** Null while it runs. */
  exit: Schema.NullOr(Schema.Struct({ code: Schema.NullOr(Schema.Int) })),
  /** Why it ended: its process exited, or the Daemon restarted. Null while it runs. */
  endedBy: Schema.NullOr(Schema.Literals(["exit", "daemon-restart"])),
});

export type TerminalSummary = typeof TerminalSummary.Type;

/**
 * Every terminal on the Host, running or ended, until it is closed (capability `terminal.list`).
 * Terminals belong to the Host, not a Workspace: group them by `cwd`.
 */
export const TerminalList = Rpc.make("terminal.list", {
  payload: {},
  success: Schema.Array(TerminalSummary),
  error: Unsupported,
});

export class TerminalCompletionError extends Schema.TaggedError<TerminalCompletionError>()(
  "TerminalCompletionError",
  { message: Schema.String }
) {}

/** Requires the `terminal.completion` capability and the same access as `terminal.input`. */
export const TerminalCompletionGenerate = Rpc.make("terminal.completionGenerate", {
  payload: {
    terminalId: TerminalId,
    cwd: Schema.String,
    /** An executable and its arguments, or shell source from a bundled spec. */
    script: Schema.Union([Schema.Array(Schema.String), Schema.String]),
    timeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    cacheKey: Schema.optionalKey(Schema.String),
  },
  success: Schema.Struct({
    stdout: Schema.String,
    exitCode: Schema.Int,
    truncated: Schema.Boolean,
    cached: Schema.Boolean,
  }),
  error: Schema.Union([TerminalCompletionError, NotFound, Unsupported]),
});

export class TerminalRpcs extends RpcGroup.make(
  TerminalOpen,
  TerminalAttach,
  TerminalAttachBinary,
  TerminalInput,
  TerminalResize,
  TerminalClose,
  TerminalList,
  TerminalCompletionGenerate
) {}
