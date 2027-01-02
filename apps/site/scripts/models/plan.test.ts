import { expect, test } from "bun:test";
import { addToArrivals, addToCatalogue, addToLabs, newModels } from "./plan";

const NOW = Date.parse("2027-01-10T00:00:00Z");

const model = (id: string, fields: Readonly<Record<string, string | boolean>> = {}) => ({
  [id]: { id, release_date: "2027-01-05", tool_call: true, ...fields },
});

const list = (providers: Readonly<Record<string, ReturnType<typeof model>>>) =>
  JSON.stringify(
    Object.fromEntries(Object.entries(providers).map(([name, models]) => [name, { models }]))
  );

test("finds a release once, under every Harness that lists it", () => {
  const found = newModels(
    list({
      anthropic: model("claude-opus-9-1"),
      "github-copilot": model("claude-opus-9.1"),
    }),
    NOW
  );

  expect(found).toEqual([
    {
      id: "claude-opus-9-1",
      lab: "Anthropic",
      released: "2027-01-05",
      harnesses: ["claude", "copilot"],
    },
  ]);
});

test.each([
  ["one the catalogue has", model("claude-opus-5-5")],
  ["an old release", model("gpt-9-sol", { release_date: "2026-10-01" })],
  ["a variant", model("gpt-9-sol-free")],
  ["a preview", model("gpt-9-sol", { status: "beta" })],
  ["a Model that can't use tools", model("gpt-9-embed", { tool_call: false })],
  ["a lab Polaris doesn't know", model("crux-9")],
  ["an id that would break out of the source", model('gpt-9",evil()],x:["')],
  ["a day that would break out of the source", model("gpt-9-sol", { release_date: '2027-01-05"' })],
])("leaves out %s", (_name, models) => {
  expect(newModels(list({ openai: models }), NOW)).toEqual([]);
});

test("the edits fit today's sources, and arrivals stay in order", async () => {
  const read = (path: string) => Bun.file(new URL(`../../../../${path}`, import.meta.url)).text();

  const added = [
    { id: "gpt-9-sol", lab: "OpenAI", released: "2026-10-10", harnesses: ["codex", "opencode"] },
  ] as const;

  const catalogue = addToCatalogue(await read("packages/protocol/src/modelCatalogue.ts"), added);
  expect(catalogue.match(/^ {2}(?:codex|opencode): \[\n {4}"gpt-9-sol",$/gm)).toHaveLength(2);

  expect(addToLabs(await read("apps/site/lib/stats/labs.ts"), added)).toContain(
    'CATALOGUE_LABS = {\n  "gpt-9-sol": "OpenAI",\n'
  );

  const arrivals = addToArrivals(await read("apps/site/lib/stats/model-arrivals.ts"), added);
  const days = [...arrivals.matchAll(/": "(\d{4}-\d{2}-\d{2})"/g)].map(([, day]) => day);
  expect(arrivals).toContain('"gpt-9-sol": "2026-10-10"');
  expect(days).toEqual(days.toSorted((a = "", b = "") => a.localeCompare(b)));
});
