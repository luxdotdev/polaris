import { expect, test } from "bun:test";
import { CrashSignature } from "@polaris/feedback/crashSignature";
import { HostInfo } from "@polaris/protocol";
import { Schema } from "effect";
import type { CrashNotice } from "../crashes/prompt.ts";
import { daemonCrashSource } from "./daemonCrashes.ts";

const view = (recentCrashes: ReadonlyArray<{ at: number; signature: string }> = []) => ({
  key: "vm",
  label: "Linux VM",
  kind: "ssh" as const,
  status: {
    state: "connected" as const,
    host: Schema.decodeUnknownSync(HostInfo)({
      hostId: "host-1",
      hostname: "vm",
      platform: "linux-arm64",
      daemonVersion: "0.2.0",
      homeDir: "/home/pi",
      startedAt: new Date().toISOString(),
      recentCrashes,
    }),
  },
});

test("only new Daemon crashes after reconnect offer a notice, with the current Host label", () => {
  const notices: CrashNotice[] = [];
  const observe = daemonCrashSource((notice) => notices.push(notice));
  const first = { at: Date.now() - 1000, signature: "0123456789abcdef".repeat(2) };
  const next = { ...first, at: Date.now() };

  observe(view());
  observe({ ...view([first]), shared: true });
  observe({ ...view(), status: { state: "reconnecting", host: view([first]).status.host } });
  expect(notices).toHaveLength(0);
  observe(view([first]));
  observe(view([first]));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({
    hostKey: "vm",
    hostLabel: "Linux VM",
    process: "daemon",
    signature: first.signature,
  });
  observe({ ...view([first, next]), label: "Renamed" });
  observe(view([first, next]));
  expect(notices.map((n) => n.hostLabel)).toEqual(["Linux VM", "Renamed"]);
});

test("one newest valid crash per snapshot, tracked by Client key rather than claimed Host ID", () => {
  const notices: CrashNotice[] = [];
  const observe = daemonCrashSource((n) => notices.push(n));
  const at = Date.now();
  const first = { at: at - 1, signature: "a".repeat(32) };
  const latest = { at, signature: "b".repeat(32) };
  const snapshot = view([first, latest]);
  observe(snapshot);
  observe({ ...view([first]), key: "other" });
  observe(snapshot);
  expect(notices.map((n) => [n.hostKey, n.signature])).toEqual([
    ["vm", latest.signature],
    ["other", first.signature],
  ]);
});

test("future times cannot outrank a current crash and malformed signatures are ignored", () => {
  const notices: CrashNotice[] = [];
  const now = Date.parse("2026-12-22T12:00:00Z");

  const observe = daemonCrashSource(
    (n) => notices.push(n),
    () => now
  );

  const snapshot = view([
    { at: now + 1e9, signature: "a".repeat(32) },
    { at: now, signature: "b".repeat(32) },
    { at: now + 1e8, signature: "c".repeat(32) },
  ]);

  Object.assign(snapshot.status.host.recentCrashes?.[2] ?? {}, { signature: "invalid" });
  observe(snapshot);
  observe(snapshot);
  expect(notices.map((n) => n.signature)).toEqual([CrashSignature.make("b".repeat(32))]);
});

test("V-455: only this computer's own Daemon vouches for the signature it reports", () => {
  const notices: CrashNotice[] = [];
  const observe = daemonCrashSource((n) => notices.push(n));
  const crashed = view([{ at: Date.now(), signature: "a".repeat(32) }]);

  for (const kind of ["local", "ssh", "wsl", "socket", "relay"] as const)
    observe({ ...crashed, key: kind, kind });

  expect(notices.map((n) => n.origin)).toEqual(["this-computer", "host", "host", "host", "host"]);
});
