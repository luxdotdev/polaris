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

/**
 * `count` endpoints added to G, G to H, H to the API 100 times: an endpoint costs 102 steps when
 * G and H are expanded once per file, and 303 when each endpoint expands them again.
 */
const shared = (count: number) =>
  [
    'import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "@effect/platform";',
    ...Array.from(
      { length: count },
      (_, at) => `const E${at} = HttpApiEndpoint.get("e${at}", "/e${at}");`
    ),
    `const G = HttpApiGroup.make("g")${Array.from({ length: count }, (_, at) => `.add(E${at})`).join("")};`,
    'const H = HttpApiGroup.make("h").add(G).prefix("/h");',
    `const Api = HttpApi.make("api")${".add(H)".repeat(100)}.prefix("/api");`,
  ].join("\n");

const walkCut = async (files: ReadonlyArray<string>) => {
  const sources = files.map((text, at) => ({ path: `src/api${at}.ts`, text }));

  return serviceRoutes(await loadAstGrep(), ".", ["effect"], sources).incomplete.includes("walk");
};

test.each([
  ["a file whose 30 endpoints reuse its groups fits, expanding each group once", [30], false],
  ["two such files share one budget and overrun it", [30, 30], true],
  ["two smaller files fit together", [15, 15], false],
])("Effect expansion budget: %s", async (_, counts, cut) => {
  expect(await walkCut(counts.map(shared))).toBe(cut);
});
