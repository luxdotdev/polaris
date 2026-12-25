import { expect, test } from "bun:test";
import type { Favicon } from "../../../../../shared/faviconContract.ts";
import { createFaviconStore } from "./favicons.ts";

const ICON: Favicon = { src: "data:image/png;base64,AAAA", tone: "mixed" };

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

test("rows for one site share a request, and hear of its icon", async () => {
  const asked: Array<string> = [];

  const store = createFaviconStore(async (host) => {
    asked.push(host);

    return ICON;
  });

  let heard = 0;

  store.subscribe(() => heard++);
  store.load("a.example");
  store.load("a.example");
  expect(store.get("a.example")).toBeNull();
  await settled();
  store.load("a.example");
  expect(store.get("a.example")).toEqual(ICON);
  expect([asked, heard]).toEqual([["a.example"], 1]);
});

test("a site without an icon, or a failed request, is asked for again when next shown", async () => {
  const answers = [() => null, () => Promise.reject(new Error("gone")), () => ICON];
  const store = createFaviconStore(async () => answers.shift()?.() ?? null);

  store.load("a.example");
  await settled();
  store.load("a.example");
  await settled();
  expect(store.get("a.example")).toBeNull();
  store.load("a.example");
  await settled();
  expect(store.get("a.example")).toEqual(ICON);
});
