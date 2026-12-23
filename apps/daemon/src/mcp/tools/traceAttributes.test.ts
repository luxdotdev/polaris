import { expect, test } from "bun:test";
import { makeSpan, withStoredTools } from "./traces.testing.ts";

const trace = (n: number) => n.toString(16).padStart(32, "0");

const MINUTE = 60_000;

const query = (id: number, system: string, status: number, at = -(4 - id) * MINUTE) => ({
  ...makeSpan(id, undefined, "data.query", 10 * id, at, trace(id)),
  attributes: [
    { key: "db.system.name", value: { stringValue: system } },
    { key: "http.response.status_code", value: { intValue: String(status) } },
  ],
});

test("traces and trace_stats filter on span attribute equality, and trace_stats groups by one attribute", () =>
  withStoredTools(async (f) => {
    await f.ingest([query(1, "sqlite", 200)]);
    await f.ingest([query(2, "sqlite", 500)]);
    await f.ingest([query(3, "postgresql", 500)]);

    const traces = await f.tool("traces").call({
      turn: "all",
      attributes: [{ key: "db.system.name", value: "sqlite" }],
    });

    expect(traces.structuredContent?.traces).toMatchObject([{ id: trace(2) }, { id: trace(1) }]);

    const stats = await f.tool("trace_stats").call({
      attributes: [{ key: "http.response.status_code", value: 500 }],
      byAttribute: "db.system.name",
    });

    expect(stats.structuredContent?.groups).toMatchObject([
      { attribute: "postgresql", count: 1 },
      { attribute: "sqlite", count: 1 },
    ]);
    // Grouped by the attribute alone, a row starts with it: no name or service before it.
    expect(stats.content[0]!.text).toContain("\ndb.system.name=postgresql  ×1");

    const named = await f.tool("trace_stats").call({ byAttribute: "db.system.name", by: "name" });
    expect(named.structuredContent?.groups).toMatchObject([
      { name: "data.query", attribute: "sqlite", count: 2 },
      { name: "data.query", attribute: "postgresql", count: 1 },
    ]);
  }));

test("invalid attribute filters and grouping keys are refused before any trace read", async () => {
  let reads = 0;

  const invalidFilters = [
    { attributes: [{ key: 'bad"key', value: "a" }] },
    { attributes: [{ key: "", value: 1 }] },
    { attributes: Array.from({ length: 6 }, () => ({ key: "db.system.name", value: "sqlite" })) },
  ];

  await withStoredTools(
    async (f) => {
      for (const input of invalidFilters) {
        expect((await f.tool("trace_stats").call(input)).structuredContent?.code).toBe("E-INPUT");
        expect((await f.tool("traces").call(input)).structuredContent?.code).toBe("E-INPUT");
      }

      expect(
        (await f.tool("trace_stats").call({ byAttribute: "a b" })).structuredContent?.code
      ).toBe("E-INPUT");
      expect(reads).toBe(0);
    },
    undefined,
    (store) => ({
      ...store,
      stats: (...args) => {
        reads++;

        return store.stats(...args);
      },
      toolList: (...args) => {
        reads++;

        return store.toolList(...args);
      },
      list: (...args) => {
        reads++;

        return store.list(...args);
      },
    })
  );
});
