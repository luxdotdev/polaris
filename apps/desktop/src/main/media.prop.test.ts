import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { mediaRange } from "./media.ts";

const sizeGen = gen.int({ min: 0, max: 20 });

const boundGen = gen.int({ min: 0, max: 25 });

const padGen = gen.constantFrom("", "0", "00");

/** Independent RFC 7233 §2.1 single byte-range oracle for safe non-negative bounds. */
const rfc7233Single = (
  spec:
    | { readonly kind: "closed"; readonly first: number; readonly last: number }
    | { readonly kind: "open"; readonly first: number }
    | { readonly kind: "suffix"; readonly length: number },
  size: number
): { readonly start: number; readonly end: number; readonly partial: true } | null => {
  if (size <= 0) return null;

  if (spec.kind === "closed") {
    if (spec.first > spec.last || spec.first >= size) return null;

    return { start: spec.first, end: Math.min(spec.last, size - 1), partial: true };
  }

  if (spec.kind === "open") {
    if (spec.first >= size) return null;

    return { start: spec.first, end: size - 1, partial: true };
  }

  if (spec.length === 0) return null;

  return { start: Math.max(0, size - spec.length), end: size - 1, partial: true };
};

propTest(
  "mediaRange matches RFC 7233 §2.1 for closed, open-ended and suffix byte ranges",
  property(
    sizeGen,
    gen.oneOf(
      gen.tuple(padGen, boundGen, padGen, boundGen).map(([p1, first, p2, last]) => ({
        header: `bytes=${p1}${first}-${p2}${last}`,
        spec: { kind: "closed" as const, first, last },
      })),
      gen.tuple(padGen, boundGen).map(([p1, first]) => ({
        header: `bytes=${p1}${first}-`,
        spec: { kind: "open" as const, first },
      })),
      gen.tuple(padGen, boundGen).map(([p2, length]) => ({
        header: `bytes=-${p2}${length}`,
        spec: { kind: "suffix" as const, length },
      }))
    ),
    (size, { header, spec }, cx) => {
      const got = mediaRange(header, size);
      const want = rfc7233Single(spec, size);

      cx.collect(want === null ? `unsatisfiable:${spec.kind}` : `satisfiable:${spec.kind}`);
      expect(got, "matches-rfc7233-oracle").toEqual(want);

      if (got !== null) {
        expect(got.partial, "range-is-partial").toBe(true);
        expect(got.start, "start-non-negative").toBeGreaterThanOrEqual(0);
        expect(got.start, "start-lte-end").toBeLessThanOrEqual(got.end);
        expect(got.end, "end-lt-size").toBeLessThan(size);
      }
    }
  )
);

propTest(
  "mediaRange returns full representation for null and refuses multipart or malformed headers",
  property(
    sizeGen,
    gen.oneOf(
      gen.constantFrom(
        "",
        "garbage",
        "bytes=",
        "bytes=-",
        "bytes=0-1,2-3",
        "bytes=0-1, 2-3",
        "items=0-5",
        "bytes=a-b",
        "bytes=0-5 ",
        " bytes=0-5",
        "bytes=-1-2",
        "bytes=0--5",
        "bytes=9007199254740992-"
      ),
      gen
        .tuple(boundGen, boundGen, boundGen, boundGen)
        .map(([a, b, c, d]) => `bytes=${a}-${b},${c}-${d}`)
    ),
    (size, badHeader) => {
      const whole = mediaRange(null, size);
      expect(whole, "null-returns-full-non-partial").toEqual({
        start: 0,
        end: size - 1,
        partial: false,
      });
      expect(mediaRange(badHeader, size), "refuses-multipart-or-malformed").toBeNull();
    }
  )
);
