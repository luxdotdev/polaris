import { expect, test } from "bun:test";
import { HostInfo } from "@polaris/protocol";
import { Schema } from "effect";
import type { CrashNotice } from "../crashes/prompt.ts";
import { daemonCrashSource } from "./daemonCrashes.ts";

test("only new Daemon crashes after reconnect offer a notice, with the current Host label", () => {
  const notices: CrashNotice[] = [];
  const observe = daemonCrashSource((notice) => notices.push(notice));
  const first = { at: Date.now() - 1000, signature: "0123456789abcdef".repeat(2) };
  const next = { ...first, at: Date.now() };

  const view = (recentCrashes: ReadonlyArray<typeof first> = []) => ({
    key: "vm",
    label: "Linux VM",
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
