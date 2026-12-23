/**
 * The agent's stdin as an ordered line writer, one line in flight at a time. On macOS a
 * Harness's stdin is a Unix-domain socket, and Bun's `FileSink` refuses a write with ENOBUFS
 * or EAGAIN when the kernel is short of socket buffers. A refusal that settles within the
 * send call (a throw, or a Promise already rejected) wrote none of the line, so it is retried;
 * a Promise that rejects later may have sent part of the line, so the agent fails instead.
 */
import { Schema } from "effect";

/** The errors a full or starved socket returns instead of blocking. */
const isTransient = Schema.is(
  Schema.Struct({ code: Schema.Literals(["EAGAIN", "EWOULDBLOCK", "ENOBUFS"]) })
);

/** What `FileSink.write` or `flush` returns: bytes, or a Promise for the unsent tail. */
export type Sent = number | Promise<number> | undefined;

export interface AgentInputOptions {
  /** Sends one whole line as `FileSink.write` and `flush` do: a throw, a value or a Promise. */
  readonly send: (line: string) => Sent;
  /** A queued line failed for good: a lasting error, a late one, or a refusal past `giveUpMs`. */
  readonly onFailure: (cause: unknown) => void;
  readonly retryMs?: number;
  readonly giveUpMs?: number;
  /** Clock in milliseconds; injectable for tests. */
  readonly now?: () => number;
  /** Schedules a retry callback and returns its cancel function; injectable for tests. */
  readonly schedule?: (fn: () => void, ms: number) => () => void;
}

export interface AgentInput {
  /** Sends the line now, or queues it behind the line in flight; throws other errors. */
  readonly write: (line: string) => void;
  /** Drops queued lines and the retry timer; nothing is sent and `onFailure` is never called. */
  readonly close: () => void;
}

const ignore = () => {};

const defaultSchedule = (fn: () => void, ms: number) => {
  const timer = setTimeout(fn, ms);

  return () => clearTimeout(timer);
};

export const agentInput = ({
  send,
  onFailure,
  retryMs = 5,
  giveUpMs = 10_000,
  now = Date.now,
  schedule = defaultSchedule,
}: AgentInputOptions): AgentInput => {
  const backlog: Array<string> = [];
  let busy = false;
  let closed = false;
  let stalledAt = 0;
  let cancelRetry: (() => void) | undefined;

  const close = () => {
    closed = true;
    backlog.length = 0;
    cancelRetry?.();
    cancelRetry = undefined;
  };

  const fail = (cause: unknown) => {
    if (closed) return;
    close();
    onFailure(cause);
  };

  const refused = (cause: unknown, direct: boolean) => {
    const at = now();

    if (!isTransient(cause) || at - (stalledAt ||= at) >= giveUpMs) {
      if (!direct) return fail(cause);
      backlog.shift();
      throw cause;
    }

    busy = true;

    const retry = () => {
      cancelRetry = undefined;
      busy = false;
      drain(false);
    };

    cancelRetry = schedule(retry, retryMs);
  };

  const sent = () => {
    backlog.shift();
    stalledAt = 0;
  };

  const awaitTail = (tail: Promise<unknown>) => {
    busy = true;
    tail.then(
      () => {
        busy = false;

        if (closed) return;
        sent();
        drain(false);
      },
      (cause: unknown) => {
        busy = false;
        fail(cause);
      }
    );
  };

  /** `direct`: the caller of `write` is still on the stack and gets a lasting error thrown. */
  const drain = (direct: boolean) => {
    while (!closed && !busy && backlog.length > 0) {
      let result: Sent;

      try {
        result = send(backlog[0] ?? "");
      } catch (cause) {
        return refused(cause, direct);
      }

      if (result instanceof Promise) {
        const status = Bun.peek.status(result);

        if (status === "pending") return awaitTail(result);
        result.then(ignore, ignore);

        if (status === "rejected") return refused(Bun.peek(result), direct);
      }

      sent();
      direct = false;
    }
  };

  return {
    write: (line) => {
      if (closed) throw new Error("The agent's input is closed");
      backlog.push(line);

      if (backlog.length === 1 && !busy) drain(true);
    },
    close,
  };
};
