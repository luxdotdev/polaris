import { afterEach, expect, test } from "bun:test";
import type { PushRegistration, RelayAddress } from "@polaris/protocol/relay";
import { generateRelayIdentity } from "@polaris/protocol/relay/party";
import { Effect } from "effect";
import type { ReactElement } from "react";
import { mount, rendered } from "../hookHarness.testing.ts";
import type { DaemonClient } from "@polaris/client/rpc";
import type { HostConnection, LiveHost } from "../runtime/hostConnection.ts";
import { GalleryHosts } from "../runtime/hosts.tsx";
import { native, resetNative } from "../runtime/native.testing.ts";
import { isProvider, provided } from "../settings/telemetry/render.testing.ts";
import type { PushLinkedHost } from "./useHostRegistrations.ts";
import { usePush } from "./usePush.ts";

afterEach(resetNative);

/** A linked Host whose Daemon keeps every registration it is sent, newest last. */
const fakeHost = (hostId: string) => {
  const listeners = new Set<() => void>();
  const keys = new Array<string>();
  let live: LiveHost | null = null;

  const registerPush = ({ pushKey }: PushRegistration) =>
    Effect.sync(() => void keys.push(pushKey));

  /** One per connection. */
  const connect = () => {
    // SAFETY: it answers as the RPC does, for the one way usePush calls it.
    const only = { "devices.registerPush": registerPush as DaemonClient["devices.registerPush"] };

    // SAFETY: registering for push is the only call made here.
    return only as DaemonClient;
  };

  const set = (up: boolean) => {
    // SAFETY: only the client is read here, one per connection.
    live = up ? ({ client: connect() } as LiveHost) : null;

    for (const listener of listeners) listener();
  };

  set(true);

  const read: Pick<HostConnection, "hostId" | "name" | "live" | "run" | "subscribe"> = {
    hostId,
    name: hostId,
    live: () => live,
    run: (call) =>
      live === null ? Promise.reject(new Error("offline")) : Effect.runPromise(call(live.client)),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };

  // SAFETY: usePush reads only these of a connection.
  const connection = read as HostConnection;

  // SAFETY: a relay address is only signed and compared here.
  const link: PushLinkedHost = { hostId, hostAddress: hostId as RelayAddress };

  return { keys, set, connection, link };
};

/** Mounts `hook` where `useHosts` reads `hosts`. */
const mountAmong = (hosts: ReadonlyArray<HostConnection>, hook: () => void) => {
  const element: ReactElement<{ readonly value?: object }> = rendered(() =>
    GalleryHosts({ hosts, children: null })
  );

  if (!isProvider(element)) throw new Error("GalleryHosts provides the Hosts");

  return mount(() => provided(element, hook));
};

test("after an unlink the Hosts that remain get a new key, one offline once it is back (V-555)", async () => {
  const [studio, rpi, shared] = [fakeHost("studio"), fakeHost("rpi"), fakeHost("shared")];
  const identity = generateRelayIdentity();
  let linked = [studio, rpi, shared].map(({ link }) => link);

  const hosts = [studio, rpi, shared].map(({ connection }) => connection);
  let loaded = false;
  const app = mountAmong(hosts, () => usePush(identity, linked, loaded));

  await app.settle();
  // The Keychain isn't read yet, so no Host counts as unlinked and none gets a key.
  expect(native.pushKey).toBeNull();

  loaded = true;
  app.rerender();
  await app.settle();
  const first = native.pushKey ?? "";

  expect([studio.keys, rpi.keys, shared.keys]).toEqual([[first], [first], [first]]);

  rpi.set(false);
  linked = [studio.link, rpi.link];
  app.rerender();
  await app.settle();
  const second = native.pushKey ?? "";

  expect(second).not.toBe(first);
  expect([studio.keys, rpi.keys, shared.keys]).toEqual([[first, second], [first], [first]]);

  rpi.set(true);
  await app.settle();
  expect(rpi.keys).toEqual([first, second]);
  app.unmount();
});
