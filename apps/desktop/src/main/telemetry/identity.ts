import { rmSync } from "node:fs";
import { join } from "node:path";
import type { IdentityRecord, SenderIdentity } from "@polaris/telemetry/send";

export const removeObsoleteDesktopIdentity = (dir: string) =>
  rmSync(join(dir, "identity.json"), { force: true });

/** The Desktop App's single Installation ID; keys live only in the supplied secure record. */
export const createDesktopSenderIdentity = (
  root: string,
  record: IdentityRecord,
  now: () => number = Date.now
): SenderIdentity => {
  removeObsoleteDesktopIdentity(root);

  let loaded: SenderIdentity | undefined;
  let loading: Promise<SenderIdentity> | undefined;
  let resetting: ReturnType<SenderIdentity["reset"]> | undefined;

  const load = () =>
    (loading ??= import("@polaris/telemetry/send").then(({ senderIdentity }) => {
      loaded = senderIdentity({ root, record, now, processKind: "client" });

      return loaded;
    }));

  return {
    ids: async () => {
      const identity = await load();

      return resetting ?? identity.ids();
    },
    peekId: async () => {
      const identity = await load();

      if (resetting !== undefined) await resetting;

      return identity.peekId();
    },
    getOrCreate: async () => {
      const identity = await load();

      if (resetting !== undefined) await resetting;

      return identity.getOrCreate();
    },
    reset: () => {
      resetting ??= load()
        .then((identity) => {
          removeObsoleteDesktopIdentity(root);
          identity.forgetRegistration();

          return identity.reset();
        })
        .finally(() => {
          resetting = undefined;
        });

      return resetting;
    },
    registered: (id) => loaded?.registered(id) ?? false,
    markRegistered: (id) => loaded?.markRegistered(id),
    forgetRegistration: () => loaded?.forgetRegistration(),
    get registration() {
      return loaded?.registration;
    },
  };
};
