import { expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { TurnContext } from "./context.ts";
import { ContextShown, contextShownOf } from "./contextShown.ts";

const context: TurnContext = {
  turnId: "t-1",
  turnNumber: 1,
  working: false,
  label: "Edited serve.ts",
  focusKey: "t-1:file:serve.ts",
  path: "serve.ts",
  finding: null,
  also: [],
};

const CONNECTIONS: ReadonlyArray<ConnectionState> = [
  "connected",
  "reconnecting",
  "needs-attention",
  "offline",
];

const LINE = {
  reconnecting: "vega-studio reconnecting",
  "needs-attention": "vega-studio needs attention",
  offline: "vega-studio offline",
} as const;

test("what has arrived shows whatever the Host does; until then an away Host is named", () => {
  forEveryCombination(
    { folded: [false, true], focused: [false, true], connection: CONNECTIONS },
    ({ folded, focused, connection }) => {
      const shown = contextShownOf({
        folded,
        context: focused ? context : null,
        connection,
        hostName: "vega-studio",
      });

      if (focused) expect(shown).toEqual(ContextShown.Focused({ context }));
      else if (folded) expect(shown).toEqual(ContextShown.Unfocused());
      else if (connection === "connected") expect(shown).toEqual(ContextShown.Connecting());
      else expect(shown).toEqual(ContextShown.Away({ line: LINE[connection] }));
    }
  );
});
