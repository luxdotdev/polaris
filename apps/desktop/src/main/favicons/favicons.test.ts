import { expect, test } from "bun:test";
import type { Favicon } from "../../shared/faviconContract.ts";
import { createFavicons, FAVICON_LIMITS, type FaviconFile } from "./index.ts";

const ICON: Favicon = { src: "data:image/png;base64,AAAA", tone: "mixed" };

const inMemory = (text: string | null = null) => {
  const file = { text, writes: 0 };

  const seam: FaviconFile = {
    read: async () => file.text,
    write: async (next) => {
      file.text = next;
      file.writes++;
    },
  };

  return { file, seam };
};

const world = (answer: (host: string) => Promise<Favicon | null>, text: string | null = null) => {
  const { file, seam } = inMemory(text);
  const clock = { now: 1_000_000 };
  const asked: Array<string> = [];

  const ask = (host: string) => {
    asked.push(host);

    return answer(host);
  };

  const open = (network = true) =>
    createFavicons({ ask: network ? ask : null, file: seam, now: () => clock.now });

  return { file, clock, asked, open };
};

test.each([
  ["an icon", () => Promise.resolve(ICON), ICON, FAVICON_LIMITS.iconMs],
  ["no icon", () => Promise.resolve(null), null, FAVICON_LIMITS.noIconMs],
  ["no answer", () => Promise.reject(new Error("offline")), null, FAVICON_LIMITS.unreachableMs],
] as const)("%s holds for its time, then the site is asked again", async (_, answer, shown, ms) => {
  const { clock, asked, open } = world(answer);
  const favicons = open();

  expect(await favicons.get("a.example")).toEqual(shown);
  clock.now += ms - 1;
  expect(await favicons.get("a.example")).toEqual(shown);
  expect(asked).toHaveLength(1);
  clock.now += 1;
  await favicons.get("a.example");
  expect(asked).toHaveLength(2);
});

test("answers outlive a restart, but not that a site couldn't be reached", async () => {
  const { asked, open } = world((host) =>
    host === "away.example" ? Promise.reject(new Error("offline")) : Promise.resolve(ICON)
  );

  const first = open();

  await Promise.all(["a.example", "away.example"].map(first.get));
  await first.settled();
  asked.length = 0;

  const second = open();

  expect(await second.get("a.example")).toEqual(ICON);
  await second.get("away.example");
  expect(asked).toEqual(["away.example"]);
});

test("without a network, kept icons show and nothing is asked", async () => {
  const { asked, open } = world(async () => ICON);
  const online = open();

  await online.get("a.example");
  await online.settled();
  asked.length = 0;
  const offline = open(false);

  expect(await offline.get("a.example")).toEqual(ICON);
  expect(await offline.get("b.example")).toBeNull();
  expect(asked).toEqual([]);
});

test.each([
  ["not JSON", "{"],
  ["another version", '{"version":2,"sites":[]}'],
  [
    "an image Polaris didn't make",
    '{"version":1,"sites":[{"host":"a.example","at":1000000,"icon":{"src":"https://b.example/i.png","tone":"mixed"}}]}',
  ],
  [
    "a time to come",
    `{"version":1,"sites":[{"host":"a.example","at":9e15,"icon":{"src":"${ICON.src}","tone":"mixed"}}]}`,
  ],
])("a file with %s counts as nothing kept", async (_, text) => {
  const { asked, open } = world(async () => null, text);

  expect(await open().get("a.example")).toBeNull();
  expect(asked).toEqual(["a.example"]);
});

test("a name that can't be a public site is never asked", async () => {
  const { asked, open } = world(async () => ICON);
  const { get } = open();

  for (const host of ["localhost", "nas.local", "10.0.0.1", "router", "a.example/x"])
    expect(await get(host)).toBeNull();
  expect(asked).toEqual([]);
});

test("a burst of sites is one write", async () => {
  const { file, open } = world(async () => ICON);
  const favicons = open();

  await Promise.all(Array.from({ length: 20 }, (_, n) => favicons.get(`s${n}.example`)));
  await favicons.settled();
  expect(file.writes).toBe(1);
});
