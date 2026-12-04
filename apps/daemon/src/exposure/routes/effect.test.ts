import { expect, test } from "bun:test";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { serviceRoutes } from "./index.ts";

/** Under 1 KB of chains where each level adds the one below twelve times: 12^4 scopes if expanded. */
const fanOut = () => {
  const adds = (name: string) => `.add(${name})`.repeat(12);

  return [
    'import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "@effect/platform";',
    'const E = HttpApiEndpoint.get("e", "/e");',
    `const G1 = HttpApiGroup.make("g1")${adds("E")}.prefix("/g1");`,
    `const G2 = HttpApiGroup.make("g2")${adds("G1")}.prefix("/g2");`,
    `const G3 = HttpApiGroup.make("g3")${adds("G2")}.prefix("/g3");`,
    `const Api = HttpApi.make("api")${adds("G3")}.prefix("/api");`,
  ].join("\n");
};

test("Effect chains that fan out stop at the expansion budget and say the walk was cut", async () => {
  const napi = await loadAstGrep();
  const started = performance.now();
  const found = serviceRoutes(napi, ".", ["effect"], [{ path: "src/api.ts", text: fanOut() }]);

  expect(found.incomplete).toContain("walk");
  expect(performance.now() - started).toBeLessThan(2_000);
});
