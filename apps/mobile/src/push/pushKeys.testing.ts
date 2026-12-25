/** A Keychain and native push key in memory, which outlive the app's process as the real ones do. */
import type { PushKeysIo } from "./pushKeys.ts";

interface Phone {
  key: string | null;
  record: string | null;
  /** The calls the Keychain refuses. */
  readonly refuse: Set<keyof PushKeysIo>;
}

export const memoryKeys = (stored: string | null = null) => {
  let made = 0;

  const phone: Phone = { key: null, record: stored, refuse: new Set() };

  const guarded = async <A>(op: keyof PushKeysIo, run: () => A): Promise<A> => {
    if (phone.refuse.has(op)) throw new Error("errSecInteractionNotAllowed");

    return run();
  };

  const io: PushKeysIo = {
    key: () => guarded("key", () => (phone.key ??= `key-${++made}`)),
    rotate: () => guarded("rotate", () => (phone.key = `key-${++made}`)),
    load: () => guarded("load", () => phone.record),
    save: (record) => guarded("save", () => void (phone.record = record)),
  };

  return { phone, io };
};
