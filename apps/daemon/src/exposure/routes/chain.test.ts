import { expect, test } from "bun:test";
import { MAX_SERVICE_ROUTES } from "@polaris/protocol";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { chainRoutes, MAX_CHAIN_STEPS } from "./chain.ts";
import { serviceRoutes } from "./index.ts";

/** 1.2 KB of code whose routers mount the one below twice per level: 2^19 routes if expanded. */
const doubling = (levels: number) => {
  const lines = [
    'import express from "express";',
    "const r0 = express.Router();",
    'r0.get("/x", (req, res) => res.send("x"));',
  ];

  for (let level = 1; level <= levels; level++)
    lines.push(
      `const r${level} = express.Router();`,
      `r${level}.use("/a", r${level - 1});`,
      `r${level}.use("/b", r${level - 1});`
    );

  lines.push("const app = express();", `app.use(r${levels});`, "app.listen(3000);");

  return [{ path: "src/server.ts", text: lines.join("\n") }];
};

test("a router mounted twice per level stops at the step budget instead of expanding 2^19 routes", async () => {
  const napi = await loadAstGrep();
  const started = performance.now();
  const chained = chainRoutes(napi, doubling(19));

  expect(chained.truncated).toBe(true);
  expect(chained.routes.length).toBeLessThanOrEqual(MAX_CHAIN_STEPS);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("the feed says a Service's routes were cut short when the walk ran out", async () => {
  const { routes, incomplete } = serviceRoutes(await loadAstGrep(), ".", ["express"], doubling(19));

  expect(incomplete).toEqual(["walk", "routes"]);
  expect(routes.length).toBeLessThanOrEqual(MAX_SERVICE_ROUTES);
});

test("a small doubling tree is walked in full", async () => {
  const chained = chainRoutes(await loadAstGrep(), doubling(3));

  expect(chained.truncated).toBe(false);
  expect(chained.routes.map((route) => route.path).sort()).toEqual(
    ["aaa", "aab", "aba", "abb", "baa", "bab", "bba", "bbb"].map(
      (path) => `/${path.split("").join("/")}/x`
    )
  );
});
