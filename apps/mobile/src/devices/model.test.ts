import { expect, test } from "bun:test";
import { LinkedDevice, LinkedDeviceId, Timestamp } from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { feedEnd, feedStart, feedValue, ResourceView } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { deviceHosts, type DeviceFeed, devicesViewOf, isBrowser, linkedRows } from "./model.ts";

const at = Timestamp.make("2026-12-16T08:00:00Z");

const device = (name: string, kind?: "app" | "web-app", unlinkedAt: Timestamp | null = null) => {
  const fields = {
    name,
    id: LinkedDeviceId.make(name),
    createdAt: at,
    lastUsedAt: null,
    unlinkedAt,
    relayAddress: RelayAddress.make("a".repeat(22)),
    noiseKey: "b".repeat(43),
  };

  return new LinkedDevice(kind === undefined ? fields : { ...fields, kind });
};

test("the notifying Host leads, with no development bridge or Teammate connection", () => {
  const own = { hostId: "mac", route: "relay", teammate: null } as const;
  const shared = { ownerName: "Lee", personId: "p", role: "commenter" } as const;

  const hosts = [
    own,
    { ...own, hostId: "dev", route: "dev-bridge" },
    { ...own, hostId: "linux" },
    { ...own, hostId: "shared", teammate: shared },
  ] as const;

  expect(deviceHosts(hosts, "linux").map((h) => h.hostId)).toEqual(["linux", "mac"]);
  expect(deviceHosts(hosts, undefined).map((h) => h.hostId)).toEqual(["mac", "linux"]);
});

test("only active Web App browsers offer Unlink, ahead of permanent and legacy links", () => {
  const rows = linkedRows([
    device("legacy"),
    device("phone", "app"),
    device("Safari", "web-app"),
    device("Chrome", "web-app", at),
    device("old phone", "app", at),
  ]);

  expect(rows.map((row) => [row.name, isBrowser(row)])).toEqual([
    ["Safari", true],
    ["legacy", false],
    ["phone", false],
  ]);
});

test("an unavailable Host never shows actionable devices, even after a successful read", () => {
  const start: DeviceFeed = feedStart();
  const ready = feedValue(start, [device("Safari", "web-app")]);

  const feeds = {
    Loading: start,
    Ready: ready,
    Empty: feedValue(start, []),
    Failed: feedEnd(ready, "failed"),
  };

  const domains = {
    connection: ["connected", "reconnecting", "offline", "needs-attention"],
    feed: ["Loading", "Ready", "Empty", "Failed"],
  } as const;

  forEveryCombination(domains, ({ connection, feed }) => {
    const view = devicesViewOf(feeds[feed], connection);

    if (connection === "connected") expect(view._tag).toBe(feed);
    else expect(ResourceView.$is("Away")(view) && view.connection).toBe(connection);
  });
});
