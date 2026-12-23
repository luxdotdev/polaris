import { expect, test } from "bun:test";
import { html } from "./pages.ts";

test("a page can't be framed, runs no script, and carries the style its policy allows", async () => {
  const page = html("Can't sign in", "<p>Sign-in didn't finish.</p>", 400);
  const policy = (page.headers.get("content-security-policy") ?? "").split("; ");
  const style = /<style>([\s\S]*?)<\/style>/.exec(await page.text())?.[1] ?? "";
  const hash = new Bun.CryptoHasher("sha256").update(style).digest("base64");

  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain(`style-src 'sha256-${hash}'`);
  // A client logo on the consent page is any https image.
  expect(policy).toContain("img-src https:");
  // Chromium applies form-action to the redirect after Connect, which goes to the client.
  expect(policy.some((directive) => directive.startsWith("form-action"))).toBe(false);
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  expect(page.headers.get("x-content-type-options")).toBe("nosniff");
});
