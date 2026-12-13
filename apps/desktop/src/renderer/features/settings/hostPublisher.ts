/**
 * One sync at a time per Host for a setting the app publishes to every Host (ENG-1473). A change
 * made while a sync runs waits, and only the latest one runs next, so the Host ends on it.
 */

interface Job<T> {
  readonly key: string;
  readonly encoded: string;
  readonly value: T;
}

export interface HostPublisher<T> {
  /** Brings the Host to `value`, unless that was already asked for on this connection. */
  readonly publish: (hostKey: string, epoch: number, value: T) => void;
  /** Forgets what was asked, so a test starts from no Host. */
  readonly reset: () => void;
}

/** `sync` reads the Host and writes when it differs; it resolves true when the Host holds `value`. */
export const hostPublisher = <T>(
  sync: (hostKey: string, value: T) => Promise<boolean>,
  encode: (value: T) => string = JSON.stringify
): HostPublisher<T> => {
  /** What was last asked per Host and connection, so a re-render doesn't ask again. */
  const asked = new Map<string, string>();
  /** The job waiting behind each Host's running sync; null when none waits. */
  const waiting = new Map<string, Job<T> | null>();

  const attempt = async (hostKey: string, job: Job<T>) => {
    const ok = await sync(hostKey, job.value).catch(() => false);

    // Tried again on the next change or connection.
    if (!ok && asked.get(job.key) === job.encoded) asked.delete(job.key);
  };

  const drain = async (hostKey: string, first: Job<T>) => {
    waiting.set(hostKey, null);

    for (let job: Job<T> | null | undefined = first; job; job = waiting.get(hostKey)) {
      waiting.set(hostKey, null);
      await attempt(hostKey, job);
    }

    waiting.delete(hostKey);
  };

  return {
    publish: (hostKey, epoch, value) => {
      const key = `${hostKey}\u0000${epoch}`;
      const encoded = encode(value);

      if (asked.get(key) === encoded) return;
      asked.set(key, encoded);
      const job = { key, encoded, value };

      if (waiting.has(hostKey)) waiting.set(hostKey, job);
      else void drain(hostKey, job);
    },
    reset: () => {
      asked.clear();
      waiting.clear();
    },
  };
};
