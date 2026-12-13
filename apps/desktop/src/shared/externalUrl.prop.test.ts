import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { externalUrl } from "./externalUrl.ts";

const WEB_SCHEMES = gen.constantFrom("http://", "https://", "HTTP://", "HTTPS://", "HtTpS://");

const NON_WEB_SCHEMES = gen.constantFrom(
  "file://",
  "javascript:",
  "data:",
  "ftp://",
  "polaris://",
  "ws://",
  "wss://",
  "mailto:",
  "about:",
  "http:",
  "https:",
  "//",
  ""
);

const HOSTS = gen.constantFrom(
  "example.com",
  "EXAMPLE.COM",
  "localhost",
  "localhost:3000",
  "127.0.0.1:5173",
  "[::1]:3000",
  "sub.domain.test:8443",
  "bücher.example",
  ""
);

const USERINFO = gen.constantFrom("", "@", ":@", "user@", "user:pass@", ":secret@", "a%40b:c@");

const PATH_ATOM = gen.constantFrom(
  "/",
  "a",
  "b",
  "..",
  "?",
  "&",
  "=",
  "#",
  "%20",
  "%5c",
  "\\",
  " ",
  "\t",
  "\n",
  "\x00",
  "\x7f",
  "\u0085",
  "\u00a0",
  "é"
);

const tail = gen.stringOf(PATH_ATOM, { minLength: 0, maxLength: 8 });

const candidateUrl = gen.oneOf(
  gen
    .tuple(gen.oneOf(WEB_SCHEMES, NON_WEB_SCHEMES), USERINFO, HOSTS, tail)
    .map(([s, u, h, t]) => `${s}${u}${h}${t}`),
  gen.url().map((u) => u.href),
  gen.string({ maxLength: 24 })
);

propTest(
  "externalUrl is idempotent and outputs only canonical http/https URLs without userinfo",
  property(candidateUrl, (input, cx) => {
    const out = externalUrl(input);

    if (out === null) {
      cx.collect("rejected");

      return;
    }

    cx.collect("accepted");
    expect(externalUrl(out), "idempotent").toBe(out);

    const parsed = new URL(out);
    expect(parsed.protocol === "http:" || parsed.protocol === "https:", "only-http-or-https").toBe(
      true
    );
    expect(parsed.hostname.length, "non-empty-hostname").toBeGreaterThan(0);
    expect(parsed.username, "empty-username").toBe("");
    expect(parsed.password, "empty-password").toBe("");
    expect(parsed.href, "canonical-whatwg-href").toBe(out);

    const authority = out.slice(out.indexOf("://") + 3).split(/[/?#]/)[0] ?? "";
    expect(authority.includes("@"), "no-at-in-authority").toBe(false);
    expect(/\s|\\/.test(out), "no-whitespace-or-backslash").toBe(false);
  })
);

propTest(
  "externalUrl refuses non-empty userinfo",
  property(
    WEB_SCHEMES,
    gen.constantFrom("u", "user", "a%40b", ""),
    gen.constantFrom("p", "secret", ""),
    gen.constantFrom("example.com", "localhost:3000", "127.0.0.1"),
    gen.constantFrom("", "/", "/path?q=1"),
    (scheme, user, pass, host, path) => {
      if (user === "" && pass === "") return;
      const auth = pass === "" ? `${user}@` : `${user}:${pass}@`;
      expect(externalUrl(`${scheme}${auth}${host}${path}`), "userinfo-rejected").toBeNull();
    }
  )
);

propTest(
  "externalUrl refuses non-http(s) schemes",
  property(
    NON_WEB_SCHEMES,
    gen.constantFrom("example.com/a", "localhost:3000", "alert(1)", "text/html,hi", "session/h/s"),
    (scheme, body) => {
      expect(externalUrl(`${scheme}${body}`), "non-web-scheme-rejected").toBeNull();
    }
  )
);

const ACCEPTED_HOSTS = gen.constantFrom(
  "example.com",
  "EXAMPLE.COM",
  "localhost",
  "localhost:3000",
  "127.0.0.1:5173",
  "[::1]:3000",
  "sub.domain.test:8443",
  "bücher.example"
);

const SAFE_PATH_ATOM = gen.constantFrom("/", "a", "b", "..", "?", "&", "=", "#", "%20", "%5c", "é");

propTest(
  "externalUrl accepts every http(s) URL with a host and no userinfo, whitespace or controls",
  property(
    WEB_SCHEMES,
    ACCEPTED_HOSTS,
    gen.stringOf(SAFE_PATH_ATOM, { minLength: 0, maxLength: 8 }),
    (scheme, host, tail) => {
      const input = `${scheme}${host}${tail === "" ? "" : `/${tail}`}`;

      expect(externalUrl(input), "web-url-accepted-as-its-whatwg-href").toBe(new URL(input).href);
    }
  )
);
