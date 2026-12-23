import { expect, test } from "bun:test";
import { DataSource, DataValueTags, RequestId } from "@polaris/protocol";
import { Effect } from "effect";
import { DataApprovalRequired } from "../../data/approvalRequired.ts";
import { result, source, sourceFields, toolsWithData } from "./data.testing.ts";

const text = (value: { content: ReadonlyArray<{ text: string }> }) => value.content[0]!.text;

const named = (name: string, fields: Partial<typeof sourceFields> = {}) =>
  new DataSource({ ...sourceFields, id: `s-${name}`, name, ...fields });

const withSources = (sources: ReadonlyArray<DataSource>) => {
  const seen: Array<string> = [];

  const tool = toolsWithData({
    sources: () => Effect.succeed({ checkout: "~/code/ledger", sources }),
    query: (input) =>
      Effect.sync(() => {
        seen.push(input.source);

        return result;
      }),
  });

  return { tool, seen };
};

test("data_sources says which sources are down, and where Polaris looks when there are none (ENG-1238)", async () => {
  const down = named("analytics", { reachable: false, error: "connection refused" });
  const { tool } = withSources([source, down]);
  const listed = text(await tool("data_sources").call({}));

  expect(listed.split("\n").find((line) => line.startsWith("analytics"))).toEndWith(
    "unreachable: connection refused"
  );
  const app = listed.split("\n").find((line) => line.startsWith("app "));
  expect(app).toStartWith("app ");
  expect(app).not.toContain("unreachable");

  expect(text(await withSources([]).tool("data_sources").call({}))).toContain(
    "Polaris looks in .env, compose and config files; the user can add a source in Data (⌘4)."
  );
});

test("query defaults source to the only readable one, and refuses with names when there are several (ENG-1238)", async () => {
  const only = withSources([source, named("blocked", { access: "denied" })]);
  const answered = await only.tool("query").call({ sql: "select 1" });

  expect(answered.isError).not.toBe(true);
  expect(only.seen).toEqual(["app"]);

  const several = withSources([source, named("analytics")]);
  const refused = await several.tool("query").call({ sql: "select 1" });

  expect(refused.structuredContent).toMatchObject({
    code: "E-INPUT",
    fix: "Pass source as one of: app, analytics.",
  });
  expect(several.seen).toEqual([]);

  const none = await withSources([]).tool("describe").call({});

  expect(none.structuredContent).toMatchObject({
    code: "E-INPUT",
    message: "This checkout has no readable data source",
  });
});

test("query params refuse the output-only Truncated and preview-only Bytes values at the schema (ENG-1238)", async () => {
  const { tool, seen } = withSources([source]);

  for (const value of [
    DataValueTags.cases.Truncated.make({ preview: "abc", bytes: 3 }),
    DataValueTags.cases.Bytes.make({ length: 3, preview: "abc" }),
  ]) {
    const refused = await tool("query").call({ sql: "select $1", params: [value] });

    expect(refused.structuredContent).toMatchObject({ code: "E-INPUT" });
  }

  expect(seen).toEqual([]);

  const bound = await tool("query").call({
    sql: "select $1",
    params: [DataValueTags.cases.Bytes.make({ length: 3, base64: "YWJj" })],
  });

  expect(bound.isError).not.toBe(true);
  expect(seen).toEqual(["app"]);
});

test("describe, query and execute are marked open-world; data_sources isn't (ENG-1238)", () => {
  const { tool } = withSources([source]);

  expect(
    ["data_sources", "describe", "query", "execute"].map(
      (name) => tool(name).annotations?.openWorldHint
    )
  ).toEqual([false, true, true, true]);
});

test("an expired approval is E-DATA-EXPIRED and says to call again (ENG-1238)", async () => {
  const required = new DataApprovalRequired({
    approvalId: RequestId.make("approval-9"),
    sourceId: source.id,
    sourceName: source.name,
  });

  const expired = await toolsWithData({
    query: () => Effect.fail(required),
    awaitApproval: () => Effect.succeed({ status: "expired", reason: "The Turn ended" }),
  })("query").call({ source: "app", sql: "select 1" });

  expect(expired.structuredContent).toMatchObject({
    code: "E-DATA-EXPIRED",
    fix: "Call query again; the user is asked again.",
  });
});
