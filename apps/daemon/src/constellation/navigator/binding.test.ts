import { expect, test } from "bun:test";
import { join } from "node:path";
import { ConstellationSettings } from "@polaris/protocol";
import { Effect } from "effect";
import { C, CID, WS } from "../../engine/constellation.testing.ts";
import { McpBinding } from "../../mcp/binding.ts";
import { McpTokens, leadStarted } from "../../mcp/tokens.ts";
import { Constellations } from "../service.ts";
import { NAV, commandId, navigator, seed, start, withStore } from "./navigator.testing.ts";

const plain = McpBinding.cases.Plain.make({
  sessionId: NAV,
  constellationId: CID,
  workspaceId: WS,
});

test.each([
  ["with a Navigator, the caller is rebound as its Navigator", true, "Navigator"],
  ["without one, the caller is rebound as its Lead (ENG-1235)", false, "Lead"],
] as const)("after plan start %s", async (_, on, tag) => {
  await withStore(async (run, _ran, dir) => {
    const bound = await run(
      Effect.gen(function* () {
        yield* seed;
        const tokens = yield* McpTokens;
        const token = yield* tokens.issue(plain);
        const graphs = yield* Constellations;

        const command = on
          ? start()
          : C.Plan.make({
              constellationId: CID,
              start: {
                name: "Importer",
                workspaceId: WS,
                leadSessionId: NAV,
                settings: new ConstellationSettings({ navigator: false }),
              },
              operations: [],
            });

        yield* graphs.command(navigator, commandId("start"), command);
        yield* (yield* leadStarted)(NAV, CID);

        return yield* tokens.authenticate(token);
      }).pipe(Effect.provide(McpTokens.layer(join(dir, "tokens.sqlite"))))
    );

    expect(bound?._tag).toBe(tag);
    expect(bound).toMatchObject({ sessionId: NAV, constellationId: CID });
  });
});
