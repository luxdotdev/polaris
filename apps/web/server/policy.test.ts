import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { pinAssets, policy } from "./policy.ts";

const markup =
  '<script type="module" src="/assets/main-1.js"></script><link rel="stylesheet" href="/assets/style-1.css">';

const relay = "wss://relay.example.test";

test("the only script allowed is the pinned entry; fetch is same-origin except the configured Relay", () => {
  const html = pinAssets(markup, (path) => Buffer.from(path.endsWith(".js") ? "main" : "css"));
  const hash = (value: string) => createHash("sha384").update(value).digest("base64");
  expect(html).toContain(`integrity="sha384-${hash("css")}"`);
  const csp = policy(html, relay);
  const directives = csp.split("; ");
  expect(directives).toContain("default-src 'none'");
  expect(directives).toContain(`script-src 'sha384-${hash("main")}' 'wasm-unsafe-eval'`);
  expect(directives).toContain(`connect-src 'self' ${relay}`);
  expect(csp).not.toMatch(/'unsafe-|https?:|\*/);
  expect(() => policy(markup, relay)).toThrow();
  expect(() => policy(html, `${relay}; script-src *`)).toThrow();
  expect(() => pinAssets(`${markup}<script>unwanted()</script>`, () => Buffer.alloc(0))).toThrow();
});
