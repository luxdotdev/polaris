import { expect, test } from "bun:test";
import { Glob } from "bun";

const SITE = `${import.meta.dir}/../../..`;

/** What each `respondToApproval` call or signature in `text` answers: its third argument. */
const answered = (text: string) =>
  [...text.matchAll(/respondToApproval\(([^,()]+),([^,()]+),([^,()]+),/g)].map((m) => m[3]?.trim());

test("every documented approval passes the request, so an older Daemon allows a write (ENG-1628)", async () => {
  const shown = new Map<string, ReadonlyArray<string | undefined>>();

  for await (const path of new Glob("{content,components}/docs/**/*.{mdx,ts,tsx}").scan(SITE)) {
    if (path.endsWith(".test.ts")) continue;
    const found = answered(await Bun.file(`${SITE}/${path}`).text());

    if (found.length > 0) shown.set(path.replaceAll("\\", "/"), found);
  }

  expect([...shown.keys()].toSorted()).toEqual([
    "components/docs/diagrams/sdk-feed.tsx",
    "components/docs/diagrams/sdk-surface-data.ts",
    "content/docs/sdk-reference.mdx",
    "content/docs/sdk.mdx",
  ]);
  expect(new Set([...shown.values()].flat())).toEqual(new Set(["approval"]));
});
