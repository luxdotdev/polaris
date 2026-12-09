import { rmSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import type { TelemetryInstallationId, TelemetryInstallationIds } from "@polaris/protocol";
import { InstallationIdentityPublic } from "@polaris/telemetry/report";
import type { InstallationIdentityStore } from "@polaris/telemetry/identity";
import { readPrivateFile, replacePrivateFile } from "./files.ts";

const SavedIdentity = Schema.Struct({
  ...InstallationIdentityPublic.fields,
  secretKeys: Schema.Struct({
    ed25519: Schema.Uint8ArrayFromBase64Url,
    mlDsa44: Schema.Uint8ArrayFromBase64Url,
  }),
  createdAt: Schema.String,
});

const IdentityFile = Schema.fromJsonString(SavedIdentity);

const decode = Schema.decodeUnknownSync(IdentityFile, { onExcessProperty: "error" });

const encode = Schema.encodeSync(IdentityFile);

export const identityFiles = (root: string, now: () => number) => {
  const keyPath = join(root, "identity.json");
  const registrationPath = join(root, "registered");

  const read = () => {
    const body = readPrivateFile(keyPath, 16_384);

    return body === undefined ? undefined : decode(body);
  };

  const store: InstallationIdentityStore = {
    load: async () => read(),
    save: async (identity) => {
      replacePrivateFile(
        keyPath,
        encode({ ...identity, createdAt: new Date(now()).toISOString() })
      );
    },
  };

  const ids = (): TelemetryInstallationIds => {
    const identity = read();

    return {
      ids:
        identity === undefined
          ? []
          : [
              {
                processKind: "daemon",
                installationId: identity.installationId,
                createdAt: identity.createdAt,
              },
            ],
    };
  };

  return {
    ids,
    peekId: (): TelemetryInstallationId | undefined => read()?.installationId,
    getOrCreate: async () => {
      const existing = read();

      if (existing !== undefined) return existing;
      const { createInstallationIdentity } = await import("@polaris/telemetry/identity");

      return createInstallationIdentity(store);
    },
    reset: async () => {
      const { resetInstallationIdentity } = await import("@polaris/telemetry/identity");
      await resetInstallationIdentity(store);

      return ids();
    },
    registered: (id: TelemetryInstallationId) => readPrivateFile(registrationPath, 32) === id,
    markRegistered: (id: TelemetryInstallationId) => replacePrivateFile(registrationPath, id),
    forgetRegistration: () => rmSync(registrationPath, { force: true }),
  };
};
