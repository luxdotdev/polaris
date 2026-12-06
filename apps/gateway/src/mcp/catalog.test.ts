import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REMOTE_CATALOG } from "@polaris/protocol";
import { INSTRUCTIONS } from "./catalog.ts";

const flat = (text: string) => text.replace(/\s+/g, " ");

const readme = flat(readFileSync(join(import.meta.dirname, "../../README.md"), "utf8"));

test.each([
  ["the initialize instructions", INSTRUCTIONS],
  ...Object.entries(REMOTE_CATALOG).map(([name, tool]) => [
    `${name}'s description`,
    tool.description,
  ]),
])("the README quotes %s as served", (_, served) => {
  expect(readme).toContain(flat(served));
});
