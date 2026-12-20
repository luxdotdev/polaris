import { ConstellationId } from "@polaris/protocol";
import { afterEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { statsFixture } from "./preview/stats.ts";
import { askStats } from "./statsClient.ts";

afterEach(() => standInBridge(null));

const C = ConstellationId.make("c-stats");

test.each([
  ["rejects", () => Promise.reject(new Error("bridge gone"))],
  [
    "throws",
    () => {
      throw new Error("bridge gone");
    },
  ],
] as const)(
  "a stats request that %s fails, and the next ask asks again (02-9)",
  async (how, fail) => {
    const bridge = installFakeBridge();
    const hostKey = `stats-host-${how}`;

    bridge.answer("constellation.stats", fail);
    const failed = await askStats(hostKey, C, 1);

    bridge.answerOk("constellation.stats", statsFixture(1));
    const again = await askStats(hostKey, C, 1);

    expect([failed, again.ok, bridge.sent("constellation.stats").length]).toEqual([
      { ok: false, error: { code: "Unknown", message: "bridge gone" } },
      true,
      2,
    ]);
  }
);
