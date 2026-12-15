import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { light, midnight } from ".";

const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");

const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** A light arm as hex: a plain colour, or a `color-mix(in oklab, #hex N%, transparent)` fill. */
function resolve(value: string): string {
  if (/^#[0-9a-f]{6,8}$/.test(value)) return value;

  const mix = /^color-mix\(in oklab, (#[0-9a-f]{6}) (\d+)%, transparent\)$/.exec(value);

  if (mix?.[1] === undefined || mix[2] === undefined)
    throw new Error(`no plain light value: ${value}`);

  return (
    mix[1] +
    Math.round(Number(mix[2]) * 2.55)
      .toString(16)
      .padStart(2, "0")
  );
}

/** Each --color token's light value: the first light-dark() arm, or the single value. */
const lightColours = () =>
  Object.fromEntries(
    [...tokens.matchAll(/--color-([a-z0-9-]+):\s*([^;]+);/g)].map(([, name = "", raw = ""]) => {
      const value = raw.replace(/\s+/g, " ").trim().toLowerCase();
      const arm = /^light-dark\((.+)\)$/.exec(value)?.[1]?.split(/,(?![^(]*\))/)[0] ?? value;

      return [camel(name), resolve(arm.trim())] as const;
    })
  );

describe("light", () => {
  test("the TS constants are tokens.css's light arms, nothing else", () => {
    expect<Record<string, string>>({ ...light }).toEqual(lightColours());
  });

  test("has every key the dark themes have, so a screen never branches on the theme", () => {
    expect(Object.keys(light).toSorted()).toEqual(Object.keys(midnight).toSorted());
  });
});
