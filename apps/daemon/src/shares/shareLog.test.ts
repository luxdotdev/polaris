/** What the share log says of a Teammate's devices (ENG-952): new ones by name, and refused ones. */
import { afterEach, expect, test } from "bun:test";
import { ShareLogEntry } from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Effect, Schema } from "effect";
import { tempDir } from "../platform/tempDir.testing.ts";
import { HostSecrets } from "../secrets/index.ts";
import { type FakeDevice } from "./issuer.testing.ts";
import { Shares } from "./service.ts";
import { MAX_REFUSALS } from "./store.ts";
import {
  OWNER,
  PERSON,
  INVITE,
  issuer,
  frozenClock,
  key,
  device,
  onHost,
  invite,
  peersReach,
  withSession,
  stopIssuers,
} from "./service.testing.ts";

afterEach(stopIssuers);

/** The log's entries of refused devices, as each Host process reads them. */
const refusals = Effect.map(
  Effect.flatMap(Shares, (shares) => shares.list(null)),
  (listings) =>
    listings
      .flatMap(({ log }) => log.filter(ShareLogEntry.guards.DeviceRefused))
      .map(({ deviceKey, reason, actor }) => ({ deviceKey, reason, actor }))
);

test("each device the Host refuses is in the owner's log once, with why, across polls and restarts (ENG-952)", async () => {
  const server = await issuer(frozenClock().now);
  const root = tempDir("pl-shares-");
  const honest = device();
  const secrets = HostSecrets.memory();

  const cases = [
    ["person", { ...device(), personId: "p2" }],
    ["person", device({ sub: "p2" })],
    ["device", device({ noiseKey: key() })],
    ["signature", device({ forged: true })],
    ["expired", device({ ttlS: -5 })],
  ] as const;

  const bad = cases.map(([, listed]) => listed);

  const expected = cases.map(([reason, { noiseKey }]) => ({
    deviceKey: noiseKey,
    reason,
    actor: null,
  }));

  await onHost(
    root,
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      yield* shares.create(invite(server), OWNER);
      server.list(INVITE, [...bad, honest]);
      yield* peersReach(1, "the honest device to be listed");
      expect(yield* refusals).toEqual(expected);

      // The issuer answers the same devices again: a later poll refuses them again.
      server.list(INVITE, bad);
      yield* peersReach(0, "the honest device to be unlisted");
      expect(yield* refusals).toEqual(expected);
    }),
    [],
    secrets
  );

  server.list(INVITE, [...bad, honest]);

  await onHost(
    root,
    server,
    Effect.andThen(
      peersReach(1, "the honest device to be listed again"),
      Effect.map(refusals, (after) => expect(after).toEqual(expected))
    ),
    [],
    secrets
  );
});

test("an issuer that lists new bad devices on every poll can't fill the owner's log", async () => {
  const server = await issuer(frozenClock().now);

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      yield* shares.create(invite(server), OWNER);

      for (let round = 0; round < 6; round++) {
        const honest = round % 2 === 0 ? [device()] : [];
        const bad = Array.from({ length: 10 }, () => ({ ...device(), personId: "p2" }));
        server.list(INVITE, [...bad, ...honest]);
        yield* peersReach(honest.length, `round ${round}`);
      }

      expect(yield* refusals).toHaveLength(MAX_REFUSALS);
    })
  );
});

test("a device is logged by the name it first gave, cleaned; a later name doesn't rewrite the log", async () => {
  const server = await issuer();
  const { listed: phone, serve } = withSession();
  const other = withSession();

  await onHost(
    tempDir("pl-shares-"),
    server,
    Effect.gen(function* () {
      const shares = yield* Shares;
      yield* shares.create(invite(server), OWNER);
      server.list(INVITE, [phone, other.listed]);
      yield* peersReach(2, "both devices to be listed");
      serve(shares);
      other.serve(shares);

      const named = (listed: FakeDevice, name: string) =>
        shares.nameDevice(
          {
            issuer: server.issuer,
            personId: PERSON,
            noiseKey: listed.noiseKey,
            relayAddress: Schema.decodeSync(RelayAddress)(listed.relayAddress),
          },
          name
        );

      const names = Effect.map(shares.list(null), (listings) =>
        listings.flatMap(({ log }) =>
          log
            .filter(ShareLogEntry.guards.DeviceAdded)
            .map(({ deviceKey, deviceName }) => [deviceKey, deviceName])
        )
      );

      // Nothing visible is no name, so the next one still counts.
      yield* named(phone, "\u200B\n");
      expect(yield* names).toEqual([
        [phone.noiseKey, null],
        [other.listed.noiseKey, null],
      ]);

      yield* named(phone, "Maya's\n\u202EMacBook");
      yield* named(phone, "Your own Mac");
      // The same name on another device is another device: only the key tells them apart.
      yield* named(other.listed, "Maya's MacBook");
      expect(yield* names).toEqual([
        [phone.noiseKey, "Maya's MacBook"],
        [other.listed.noiseKey, "Maya's MacBook"],
      ]);
    })
  );
});
