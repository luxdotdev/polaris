import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { parseDeepLink, type DeepLink } from "./deepLink.ts";

const DOC_SLUGS = ["install", "first-session", "no-such-page", "Install"];

const ATOM = gen.constantFrom(
  "a",
  "1",
  "-",
  "_",
  ".",
  "..",
  "/",
  "?",
  "#",
  "@",
  ":",
  " ",
  "\t",
  "\n",
  "\r",
  "\x00",
  "\x7f",
  "\u0085",
  "%20",
  "%2F",
  "%2f",
  "%2e%2e",
  "%00",
  "%0A",
  "%7F",
  "%C2%85",
  "%3F",
  "%23",
  "%E0%A4%A",
  "é"
);

const SAFE_ATOM = gen.constantFrom("a", "b", "1", "-", "_", ".", "%20", "%3A", "%2D", "é");

const rawSegment = gen.stringOf(ATOM, { minLength: 0, maxLength: 6 });

const safeSegment = gen.stringOf(SAFE_ATOM, { minLength: 1, maxLength: 6 });

const polarisScheme = gen.constantFrom("polaris://", "POLARIS://", "PoLaRiS://");

const anyScheme = gen.constantFrom("polaris://", "POLARIS://", "https://", "file://", "");

const docsAuth = gen.constantFrom("docs", "Docs", "DOCS");

const sessionAuth = gen.constantFrom("session", "Session", "SESSION");

const workspaceAuth = gen.constantFrom("workspace", "WorkSpace", "WORKSPACE");

const trailing = gen.constantFrom("", "/");

const structuredLink = gen.oneOf(
  gen
    .tuple(polarisScheme, docsAuth, gen.constantFrom(...DOC_SLUGS), trailing)
    .map(([s, a, slug, t]) => `${s}${a}/${slug}${t}`),
  gen
    .tuple(
      polarisScheme,
      gen.oneOf(sessionAuth, workspaceAuth),
      gen.oneOf(safeSegment, rawSegment),
      gen.oneOf(safeSegment, rawSegment),
      trailing
    )
    .map(([s, a, h, id, t]) => `${s}${a}/${h}/${id}${t}`)
);

const adversarialLink = gen
  .tuple(
    anyScheme,
    gen.oneOf(
      docsAuth,
      sessionAuth,
      workspaceAuth,
      gen.constantFrom("approve", "user@session", "session:80", "%73ession", "%53ession", ""),
      rawSegment
    ),
    gen.array(gen.oneOf(gen.constantFrom(...DOC_SLUGS, "h1", "s1", "w1", ""), rawSegment), {
      minLength: 0,
      maxLength: 4,
    }),
    gen.constantFrom("", "/", "//", "?a=1", "?approve=1", "#frag", "?", "#")
  )
  .map(([s, auth, parts, tail]) => {
    const rest = parts.length === 0 ? "" : `/${parts.join("/")}`;

    return `${s}${auth}${rest}${tail}`;
  });

const linkText = gen.frequency([
  [3, structuredLink],
  [2, adversarialLink],
]);

const segmentsOf = (link: DeepLink): ReadonlyArray<string> => {
  if (link.target === "docs") return [link.slug];

  return link.target === "session"
    ? [link.hostId, link.sessionId]
    : [link.hostId, link.workspaceId];
};

const flipAsciiCase = (text: string, mask: ReadonlyArray<boolean>): string =>
  Array.from(text, (ch, i) => {
    if (!mask[i]) return ch;

    if (ch >= "a" && ch <= "z") return ch.toUpperCase();

    if (ch >= "A" && ch <= "Z") return ch.toLowerCase();

    return ch;
  }).join("");

propTest(
  "parseDeepLink outputs valid, non-empty, slash-free, control-free segments never from query or fragment",
  property(linkText, (text, cx) => {
    const result = parseDeepLink(text);

    if ("ignored" in result) {
      cx.collect("ignored");

      return;
    }

    cx.collect(`link:${result.link.target}`);
    expect(/[?#]/.test(text), "no-query-or-fragment-in-accepted-url").toBe(false);

    for (const seg of segmentsOf(result.link)) {
      expect(seg.length, "segment-non-empty").toBeGreaterThan(0);
      expect(seg.length, "segment-within-max-length").toBeLessThanOrEqual(256);
      expect(seg.includes("/"), "segment-no-slash").toBe(false);
      expect(/\p{Cc}/u.test(seg), "segment-no-control-char").toBe(false);
    }
  })
);

propTest(
  "parseDeepLink always ignores links with a query or fragment",
  property(
    gen.constantFrom("docs/install", "session/h1/s1", "workspace/h1/w1"),
    gen.constantFrom("?", "#"),
    rawSegment,
    (body, delim, extra) => {
      const result = parseDeepLink(`polaris://${body}${delim}${extra}`);
      expect("ignored" in result, "query-or-fragment-ignored").toBe(true);
    }
  )
);

propTest(
  "parseDeepLink result is independent of authority ASCII case",
  property(
    gen.constantFrom("polaris://", "POLARIS://"),
    gen.oneOf(
      gen.constantFrom("docs", "session", "workspace", "approve", "user@session", "session:80"),
      gen.stringOf(gen.constantFrom("a", "s", "e", "d", "o", "c", "1", "-", "%2f"), {
        minLength: 1,
        maxLength: 10,
      })
    ),
    gen.oneOf(
      gen.constantFrom("/install", "/h1/s1", "/h1/w1", "/h1/s1/", "/host%20a/w%3A1"),
      gen
        .array(gen.constantFrom("install", "h1", "s1", "w1", "a%20b", ""), {
          minLength: 0,
          maxLength: 3,
        })
        .map((parts) => (parts.length === 0 ? "" : `/${parts.join("/")}`))
    ),
    gen.array(gen.bool(), { minLength: 12, maxLength: 12 }),
    (prefix, auth, rest, mask, cx) => {
      const original = `${prefix}${auth}${rest}`;
      const flipped = `${prefix}${flipAsciiCase(auth, mask)}${rest}`;
      const res = parseDeepLink(original);
      cx.collect("link" in res ? `link:${res.link.target}` : "ignored");
      expect(parseDeepLink(flipped), "authority-case-independent").toEqual(res);
    }
  )
);
