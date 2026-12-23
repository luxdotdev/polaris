import type { SenderIdentity } from "@polaris/telemetry/send";

/** Resolve the same identity store lazily from every Daemon sender. */
export const deferIdentity = (dir: string, now: () => number): SenderIdentity => {
  let identity: SenderIdentity | undefined;

  const load = async () => {
    if (identity !== undefined) return identity;
    const { identityFiles } = await import("@polaris/telemetry/send");

    return (identity ??= identityFiles(dir, now));
  };

  return {
    ids: async () => (await load()).ids(),
    peekId: async () => (await load()).peekId(),
    getOrCreate: async () => (await load()).getOrCreate(),
    reset: async () => {
      const current = await load();
      current.forgetRegistration();

      return current.reset();
    },
    registered: (id) => identity?.registered(id) ?? false,
    markRegistered: (id) => identity?.markRegistered(id),
    forgetRegistration: () => identity?.forgetRegistration(),
    get registration() {
      return identity?.registration;
    },
  };
};
