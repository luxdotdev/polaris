import { rmSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import {
  type TelemetryInstallationId,
  type TelemetryInstallationIds,
  type TelemetryProcessKind,
} from "@polaris/protocol";
import {
  createInstallationIdentity,
  resetInstallationIdentity,
  type InstallationIdentityStore,
} from "../identity/store.ts";
import { InstallationIdentityPublic, type InstallationKeyPair } from "../identity/wire.ts";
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

/** The Installation ID a sender signs with, and where its registration acknowledgement lives. */
export interface SenderIdentity {
  readonly ids: () => Promise<TelemetryInstallationIds>;
  readonly getOrCreate: () => Promise<InstallationKeyPair>;
  readonly reset: () => Promise<TelemetryInstallationIds>;
  readonly registered: (id: TelemetryInstallationId) => boolean;
  readonly markRegistered: (id: TelemetryInstallationId) => void;
  readonly forgetRegistration: () => void;
}

/** Where the saved identity (secret keys included) is kept: a private file, or a keychain entry. */
export interface IdentityRecord {
  readonly read: () => Promise<string | undefined>;
  readonly write: (body: string) => Promise<void>;
}

export interface IdentityOptions {
  /** The directory that holds the non-secret registration acknowledgement. */
  readonly root: string;
  readonly processKind: TelemetryProcessKind;
  readonly now: () => number;
  readonly record: IdentityRecord;
}

/** An Installation ID kept in `record`; registration is acknowledged in `<root>/registered`. */
export const senderIdentity = ({
  root,
  processKind,
  now,
  record,
}: IdentityOptions): SenderIdentity => {
  const registrationPath = join(root, "registered");

  const read = async () => {
    const body = await record.read();

    return body === undefined ? undefined : decode(body);
  };

  const store: InstallationIdentityStore = {
    load: read,
    save: async (identity) => {
      await record.write(encode({ ...identity, createdAt: new Date(now()).toISOString() }));
    },
  };

  const ids = async (): Promise<TelemetryInstallationIds> => {
    const identity = await read();

    return {
      ids:
        identity === undefined
          ? []
          : [
              {
                processKind,
                installationId: identity.installationId,
                createdAt: identity.createdAt,
              },
            ],
    };
  };

  return {
    ids,
    getOrCreate: () => createInstallationIdentity(store),
    reset: async () => {
      await resetInstallationIdentity(store);

      return ids();
    },
    registered: (id) => readPrivateFile(registrationPath, 32) === id,
    markRegistered: (id) => replacePrivateFile(registrationPath, id),
    forgetRegistration: () => rmSync(registrationPath, { force: true }),
  };
};

/** The Daemon's: `<root>/identity.json`, a private file (mode 0600, replaced atomically). */
export const identityFiles = (
  root: string,
  now: () => number,
  processKind: TelemetryProcessKind = "daemon"
): SenderIdentity => {
  const keyPath = join(root, "identity.json");

  return senderIdentity({
    root,
    processKind,
    now,
    record: {
      read: async () => readPrivateFile(keyPath, 16_384),
      write: async (body) => replacePrivateFile(keyPath, body),
    },
  });
};
