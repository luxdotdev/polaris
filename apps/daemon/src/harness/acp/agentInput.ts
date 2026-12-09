/**
 * The agent's stdin as an ordered line writer. On macOS a Harness's stdin is a Unix-domain
 * socket, and Bun's `FileSink.write` throws ENOBUFS or EAGAIN when the kernel is short of
 * socket buffers; such a line is retried, and later lines queue behind it, so none is lost.
 */
import { Schema } from "effect";

/** The errors a full or starved socket returns instead of blocking. */
const isTransient = Schema.is(
  Schema.Struct({ code: Schema.Literals(["EAGAIN", "EWOULDBLOCK", "ENOBUFS"]) })
);

export interface AgentInputOptions {
  /** Writes one whole line, throwing as `FileSink.write` does. */
  readonly write: (line: string) => void;
  /** A queued line failed for good: a lasting error, or a transient one past `giveUpMs`. */
  readonly onFailure: (cause: unknown) => void;
  readonly retryMs?: number;
  readonly giveUpMs?: number;
}

export interface AgentInput {
  /** Writes the line now, or queues it behind lines still being retried; throws other errors. */
  readonly write: (line: string) => void;
}

export const agentInput = ({
  write,
  onFailure,
  retryMs = 5,
  giveUpMs = 10_000,
}: AgentInputOptions): AgentInput => {
  const backlog: Array<string> = [];
  let stalledAt = 0;

  const drain = () => {
    while (backlog.length > 0) {
      try {
        write(backlog[0] ?? "");
        backlog.shift();
        stalledAt = Date.now();
      } catch (cause) {
        if (isTransient(cause) && Date.now() - stalledAt < giveUpMs)
          return void setTimeout(drain, retryMs);
        backlog.length = 0;

        return onFailure(cause);
      }
    }
  };

  return {
    write: (line) => {
      if (backlog.length > 0) return void backlog.push(line);

      try {
        write(line);
      } catch (cause) {
        if (!isTransient(cause)) throw cause;
        stalledAt = Date.now();
        backlog.push(line);
        setTimeout(drain, retryMs);
      }
    },
  };
};
