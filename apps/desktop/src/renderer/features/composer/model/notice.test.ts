import { beforeEach, describe, expect, test } from "bun:test";
import type { InstallFlowView } from "../../../../shared/api.ts";
import { daemonNotice } from "./notice.ts";

const flow = (patch: Partial<InstallFlowView>): InstallFlowView => ({
  step: "idle",
  activity: null,
  offer: null,
  outcome: null,
  problem: null,
  ...patch,
});

let opened = 0;

const openHosts = () => {
  opened += 1;
};

beforeEach(() => {
  opened = 0;
});

describe("the / menu on a Host whose daemon can't list commands", () => {
  test("says so in words, with one action that opens Settings → Hosts", () => {
    const notice = daemonNotice("This Mac", null, openHosts);

    expect(notice.message).toBe("Skills need a newer daemon on This Mac");
    expect(notice.action?.label).toBe("Upgrade daemon");
    notice.action?.run();
    expect(opened).toBe(1);
  });

  test("follows the upgrade: running, failed, done", () => {
    expect(daemonNotice("pi", flow({ step: "installing" }), openHosts)).toEqual({
      message: "Upgrading the daemon on pi…",
      action: null,
    });

    const failed = daemonNotice(
      "pi",
      flow({
        step: "blocked",
        problem: { kind: "ssh", message: "Permission denied", command: null },
      }),
      openHosts
    );

    expect(failed).toMatchObject({
      message: "Couldn't upgrade the daemon on pi: Permission denied",
      action: { label: "See why" },
    });
    failed.action?.run();
    expect(opened).toBe(1);
    expect(
      daemonNotice(
        "pi",
        flow({
          step: "ready",
          outcome: { kind: "upgraded", version: "2", from: "1", notes: [], adminCommand: null },
        }),
        openHosts
      ).action
    ).toBeNull();
  });
});
