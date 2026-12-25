/**
 * Registers this device with each Host in order: one request at a time per connection, then the
 * newest wanted, so a Host never ends up with the registration a newer one replaced (V-555).
 */

export interface Registration {
  readonly hostId: string;
  /** The connection it goes over: a new one registers again, and waits for nothing on the old. */
  readonly connection: unknown;
  /** Everything the registration says; another value registers again. */
  readonly as: string;
  /** Rejects when the Host didn't take it: the next `want` sends it again. */
  readonly send: () => Promise<void>;
}

interface Entry {
  readonly wanted: Registration;
  sending: boolean;
  next: Registration | null;
}

export const createRegistrar = () => {
  const entries = new Map<string, Entry>();

  const start = (wanted: Registration) => {
    const entry: Entry = { wanted, sending: true, next: null };

    const settled = (taken: boolean) => {
      if (entries.get(wanted.hostId) !== entry) return;
      entry.sending = false;

      if (!taken) entries.delete(wanted.hostId);

      if (entry.next !== null) start(entry.next);
    };

    entries.set(wanted.hostId, entry);
    wanted.send().then(
      () => settled(true),
      () => settled(false)
    );
  };

  return {
    want: (wanted: Registration): void => {
      const entry = entries.get(wanted.hostId);

      if (entry === undefined || entry.wanted.connection !== wanted.connection)
        return start(wanted);
      const same = entry.wanted.as === wanted.as;

      if (entry.sending) entry.next = same ? null : wanted;
      else if (!same) start(wanted);
    },
  };
};

export type Registrar = ReturnType<typeof createRegistrar>;
