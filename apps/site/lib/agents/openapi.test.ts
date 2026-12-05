import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { apiCatalog, apiCatalogResponse, API_CATALOG_TYPE } from "./api-catalog";
import { openApiDocument } from "./openapi";

const app = join(import.meta.dirname, "../../app");

const document = openApiDocument();

type Operation = {
  readonly operationId: string;
  readonly description: string;
  readonly parameters?: ReadonlyArray<{
    readonly name: string;
    readonly in: string;
    readonly schema: { readonly type: string };
  }>;
  readonly responses: Readonly<Record<string, { readonly description: string }>>;
};

const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]: [string, Operation]) => ({
    path,
    method,
    operation,
  }))
);

/** The route file Next serves a documented path from (the `.md` paths are rewrites to /md). */
function routeFile(path: string): string {
  const docMarkdown = path.match(/^\/docs\/\{slug\}\.md$/);

  if (docMarkdown) return join(app, "md/docs/[slug]/route.ts");

  const segments = path
    .split("/")
    .filter(Boolean)
    .map((part) => part.replace(/^\{(.+)\}$/, "[$1]"));

  return join(app, ...segments, "route.ts");
}

describe("/openapi.json", () => {
  test("is OpenAPI 3.1", () => {
    expect(document.openapi).toBe("3.1.0");
  });

  test("every operation has a unique id, a description, typed parameters and described responses", () => {
    const ids = operations.map(({ operation }) => operation.operationId);

    expect(new Set(ids).size).toBe(ids.length);

    for (const { operation } of operations) {
      expect(operation.operationId).toMatch(/^[a-z][A-Za-z0-9]+$/);
      expect(operation.description.length).toBeGreaterThan(30);

      for (const parameter of operation.parameters ?? [])
        expect(parameter.schema.type).toBe("string");

      for (const response of Object.values(operation.responses))
        expect(response.description.length).toBeGreaterThan(5);
    }
  });

  test("every path parameter is declared", () => {
    for (const { path, operation } of operations) {
      const inPath = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? "");

      const declared = (operation.parameters ?? [])
        .filter((p) => p.in === "path")
        .map((p) => p.name);

      expect(declared.sort()).toEqual(inPath.sort());
    }
  });

  // Catches a route that moves or goes away while the spec still offers it.
  test.each(Object.keys(document.paths))("%s has a route", (path) => {
    expect(existsSync(routeFile(path))).toBe(true);
  });
});

describe("/.well-known/api-catalog", () => {
  test("is an RFC 9727 linkset pointing at the OpenAPI document", async () => {
    const response = apiCatalogResponse("GET");

    expect(response.headers.get("content-type")).toBe(API_CATALOG_TYPE);
    expect(response.headers.get("link")).toBe('</.well-known/api-catalog>; rel="api-catalog"');
    expect(await response.json()).toEqual(apiCatalog());

    const [entry] = apiCatalog().linkset;

    expect(entry?.["service-desc"][0]?.href).toBe("https://polaris.lux.dev/openapi.json");
    expect(existsSync(join(app, "openapi.json/route.ts"))).toBe(true);
  });

  test("HEAD sends the headers and no body", async () => {
    const response = apiCatalogResponse("HEAD");

    expect(response.headers.get("link")).toContain('rel="api-catalog"');
    expect(await response.text()).toBe("");
  });
});
