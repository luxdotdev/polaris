import { expect, test } from "bun:test";
import { MAX_SERVICE_ROUTES } from "@polaris/protocol";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { chainRoutes, MAX_CHAIN_STEPS } from "./chain.ts";
import { serviceRoutes } from "./index.ts";
import { MAX_PATH_CHARS, MAX_PATHS_CHARS, pathBudget } from "./source.ts";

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
  const chained = chainRoutes(napi, doubling(19), pathBudget());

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
  const chained = chainRoutes(await loadAstGrep(), doubling(3), pathBudget());

  expect(chained.truncated).toBe(false);
  expect(chained.routes.map((route) => route.path).sort()).toEqual(
    ["aaa", "aab", "aba", "abb", "baa", "bab", "bba", "bbb"].map(
      (path) => `/${path.split("").join("/")}/x`
    )
  );
});

/** Routers ten deep, each mounting the next under a 200-char prefix and holding 100 routes. */
const longPrefixes = () => {
  const segment = (name: string) => `/${name.padEnd(199, "x")}`;
  const lines = ['import express from "express";'];

  for (let level = 0; level < 10; level++) {
    lines.push(`const r${level} = express.Router();`);

    for (let route = 0; route < 100; route++)
      lines.push(`r${level}.get("${segment(`r${route}`)}", (req, res) => res.send("x"));`);

    if (level > 0) lines.push(`r${level}.use("${segment(`m${level}`)}", r${level - 1});`);
  }

  lines.push("const app = express();", "app.use(r9);", "app.listen(3000);");

  return [{ path: "src/server.ts", text: lines.join("\n") }];
};

test("paths past the length cap are never built, and the Service says routes are missing", async () => {
  const found = serviceRoutes(await loadAstGrep(), ".", ["express"], longPrefixes());
  const chars = found.routes.reduce((total, route) => total + route.path.length, 0);

  expect(found.routes.length).toBeGreaterThan(0);
  expect(Math.max(...found.routes.map((route) => route.path.length))).toBeLessThanOrEqual(
    MAX_PATH_CHARS
  );
  expect(chars).toBeLessThanOrEqual(MAX_PATHS_CHARS);
  expect(found.incomplete).toContain("routes");
});

test("routes past a Service's path budget aren't kept", async () => {
  const budget = pathBudget(10_000);
  const chained = chainRoutes(await loadAstGrep(), longPrefixes(), budget);

  expect(chained.routes.reduce((total, route) => total + route.path.length, 0)).toBeLessThanOrEqual(
    10_000
  );
  expect(budget.dropped).toBe(true);
});
