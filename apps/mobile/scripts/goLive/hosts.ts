/**
 * The other end: a real relay process and real Daemons on throwaway homes, each seeded with
 * Workspaces and finished Agent Sessions, and one device linked to all of them.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DeviceKeys,
  deviceKeys,
  type DeviceSecrets,
  generateDeviceSecrets,
  type LinkedHost,
  linkDevice,
  readLink,
} from "@polaris/client/relay";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  Command,
  CommandId,
  HostStreamItem,
  SessionId,
  SessionPlacement,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { launchRelayDaemon, type RelayDaemon, relayProcess } from "../relay.testing.ts";
import { world } from "./clock.ts";

const WORKSPACES = 3;

const SESSIONS_PER_WORKSPACE = 8;

export const FIXTURE = `${WORKSPACES} Workspaces and ${WORKSPACES * SESSIONS_PER_WORKSPACE} idle Agent Sessions per Host`;

const PROMPT = `bench:${JSON.stringify({ items: 3, deltasPerItem: 1, deltaIntervalMs: 0 })}`;

/** A device and the Hosts it is linked to. */
export interface LinkedPhone {
  readonly keys: DeviceKeys;
  readonly hosts: ReadonlyArray<LinkedHost>;
}

export interface HostsRig {
  readonly relayUrl: string;
  /** Links a new device to every Host; two phones at once need two devices. */
  readonly linkPhone: () => Promise<{
    readonly secrets: DeviceSecrets;
    readonly hosts: ReadonlyArray<LinkedHost>;
  }>;
  readonly stop: () => Promise<void>;
}

const sessionsOf = async (client: DaemonClient) => {
  const head = await Effect.runPromise(
    client
      .subscribeHost({ afterSequence: null })
      .pipe(Stream.filter(HostStreamItem.guards.Snapshot), Stream.runHead)
  );

  return Option.getOrThrow(head).sessions.map(({ session }) => session);
};

const seed = async ({ daemon, client }: RelayDaemon) => {
  for (let w = 0; w < WORKSPACES; w += 1) {
    const workspaceId = WorkspaceId.make(await daemon.registerWorkspace());

    for (let s = 0; s < SESSIONS_PER_WORKSPACE; s += 1)
      await Effect.runPromise(
        client.dispatch({
          commandId: CommandId.make(crypto.randomUUID()),
          command: Command.cases.StartSession.make({
            sessionId: SessionId.make(crypto.randomUUID()),
            workspaceId,
            harness: "codex",
            placement: SessionPlacement.cases.InPlace.make({}),
            permissionMode: "supervised",
            model: null,
            effort: null,
            prompt: PROMPT,
            attachments: [],
          }),
        })
      );
  }

  while ((await sessionsOf(client)).some(({ state }) => state !== "idle")) await world.sleep(50);
};

const link = async ({ client }: RelayDaemon, keys: DeviceKeys): Promise<LinkedHost> => {
  const offer = await Effect.runPromise(client["devices.link"]());
  const awaited = Effect.runPromise(client["devices.awaitLink"]({ linkId: offer.linkId }));

  const [host] = await Effect.runPromise(
    Effect.flatMap(readLink(offer.linkString), (envelope) =>
      linkDevice(envelope, keys, "Bench iPhone")
    )
  );

  await awaited;

  if (host === undefined) throw new Error("the link named no Host");

  return host;
};

/** Nothing of the user's reaches the Daemons: an empty HOME, and none of this shell's `POLARIS_*`. */
const isolate = (home: string) => {
  for (const name of Object.keys(process.env))
    if (name.startsWith("POLARIS_") && !name.startsWith("POLARIS_LEASE_")) delete process.env[name];

  Object.assign(process.env, {
    HOME: home,
    POLARIS_DEVELOPER_MODE: "off",
    // Every dial comes from one address, far faster than one phone's would.
    POLARIS_RELAY_CONNECTS_PER_SECOND_PER_IP: "1000",
    POLARIS_RELAY_MAX_CONNECTIONS_PER_IP: "1000",
  });
};

export const startHosts = async (count: number): Promise<HostsRig> => {
  const home = mkdtempSync(join(tmpdir(), "polaris-go-live-"));

  isolate(home);
  const relay = relayProcess();
  const daemons: Array<RelayDaemon> = [];

  const stop = async () => {
    await Promise.all(daemons.map((daemon) => daemon.stop()));
    await relay.stop();
    rmSync(home, { recursive: true, force: true });
  };

  try {
    await relay.start();
    await Promise.all(
      Array.from({ length: count }, async () => {
        const daemon = await launchRelayDaemon(relay.url);

        daemons.push(daemon);
        await seed(daemon);
      })
    );

    const linkNext = async () => {
      const secrets = generateDeviceSecrets();
      const keys = await deviceKeys(secrets);
      const hosts: Array<LinkedHost> = [];

      for (const daemon of daemons) hosts.push(await link(daemon, keys));

      return { secrets, hosts };
    };

    // One link at a time: a Host's newer link closes its open one.
    let linking = Promise.resolve();

    return {
      relayUrl: relay.url,
      linkPhone: () => {
        const linked = linking.then(linkNext);

        linking = linked.then(() => undefined);

        return linked;
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
};
