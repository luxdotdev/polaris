import { feedEnd, feedStart, feedValue } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { IpcError } from "../../../../shared/api.ts";
import { type HostSettingsEntry, settingsViewOf } from "../hostSettings.ts";
import { type PlanLimitTools, ToolsRow, toolsOn, toolsRowOf } from "./planLimitTools.ts";

type Change = { readonly key: "planLimitTools"; readonly value: boolean };

test("the row is off only when the Host held off, usable only once read, and too old only when refused", () => {
  forEveryCombination(
    {
      held: ["none", "on", "off"],
      end: ["open", "Timeout", "Unsupported"],
      flip: ["none", "on", "off"],
      connection: ["connected", "reconnecting", "offline"],
    },
    ({ held, end, flip, connection }) => {
      const opened = feedStart<PlanLimitTools, IpcError>();
      const read = held === "none" ? opened : feedValue(opened, { planLimitTools: held === "on" });

      const entry: HostSettingsEntry<PlanLimitTools, Change> = {
        feed: end === "open" ? read : feedEnd(read, { code: end, message: "" }),
        pending:
          flip === "none"
            ? []
            : [{ seq: 1, change: { key: "planLimitTools", value: flip === "on" } }],
      };

      const row = toolsRowOf(settingsViewOf(entry, connection));
      const refused = connection === "connected" && end === "Unsupported";
      const shown = flip === "none" ? held : flip;

      expect(toolsOn(row)).toBe(refused || held === "none" || shown === "on");
      expect(ToolsRow.$is("TooOld")(row)).toBe(refused);
      expect(ToolsRow.$is("Switch")(row)).toBe(
        connection === "connected" && end === "open" && held !== "none"
      );
    }
  );
});
