import { expect, test } from "bun:test";
import { fullAccount } from "./fake.testing.ts";
import { dayOf, ageOf, fingerprintOf } from "./format.ts";
import { accountUi } from "./index.ts";
import { Bind, Recovery } from "./flows.ts";
import { renderScreen } from "./render.ts";
import { Page, serverLabelOf } from "./route.ts";
import { Load, initial } from "./state.ts";
import { Ceremony } from "./view/solo.ts";

const ui = (path: string, method = "GET") =>
  accountUi(new Request(`https://auth.polaris.lux.dev${path}`, { method }), {
    origin: "https://auth.polaris.lux.dev",
  });

test("serves its pages and leaves the server's own /account routes and every write to it", async () => {
  expect(await ui("/account/sign-in")).toBeUndefined();
  expect(await ui("/account/devices", "POST")).toBeUndefined();
  expect(await ui("/account/devices/extra")).toBeUndefined();

  const page = await ui("/account/devices");

  expect(page?.status).toBe(200);
  expect(await page?.text()).toContain("<title>Devices · Account Settings</title>");
});

test("a page runs no inline script, can't be framed, and reaches only its own origin", async () => {
  const page = await ui("/account/hosts");
  const csp = page?.headers.get("content-security-policy") ?? "";

  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(await page?.text()).not.toMatch(/<script(?![^>]*src="\/account\/app\.js")/);
});

test("the style the CSP allows by hash is the style the page carries", async () => {
  const page = await ui("/account/profile");

  const hash = /style-src 'sha256-([^']+)'/.exec(
    page?.headers.get("content-security-policy") ?? ""
  )?.[1];

  const style = /<style>([\s\S]*?)<\/style>/.exec((await page?.text()) ?? "")?.[1] ?? "";

  expect(hash).toBe(new Bun.CryptoHasher("sha256").update(style).digest("base64"));
});

test("/account?continue= is the passkey step; plain /account is Profile", async () => {
  expect(await (await ui("/account?continue=abc"))?.text()).toContain("Use your passkey");
  expect(await (await ui("/account"))?.text()).toContain(
    "<title>Profile · Account Settings</title>"
  );
});

test("the client bundles", async () => {
  const script = await ui("/account/app.js");

  expect(script?.headers.get("content-type")).toStartWith("text/javascript");
  expect((await script?.text())?.length).toBeGreaterThan(1000);
});

test("names from the account are escaped, never markup", () => {
  const account = { ...fullAccount(new Date()), name: "<img src=x onerror=alert(1)>" };

  const text = renderScreen({
    page: Page.Settings({ page: "profile" }),
    server: "Polaris Cloud",
    clock: { now: new Date() },
    state: { ...initial, load: Load.Ready({ account }) },
    ceremony: Ceremony.Idle(),
    recovery: Recovery.Offer(),
    bind: Bind.Loading(),
  }).text;

  expect(text).not.toContain("<img src=x");
  expect(text).toContain("&#60;img src=x");
});

test("Polaris Cloud by name; a self-hosted server by its host", () => {
  expect(serverLabelOf("https://auth.polaris.lux.dev")).toBe("Polaris Cloud");
  expect(serverLabelOf("https://accounts.example.org")).toBe("accounts.example.org");
});

test("dates read as today with a time, this year's day, or a day with its year", () => {
  const clock = { now: new Date("2026-12-16T12:00:00Z"), timeZone: "UTC" };

  expect(dayOf("2026-12-16T09:41:00Z", clock)).toBe("today 09:41");
  expect(dayOf("2026-10-03T09:41:00Z", clock)).toBe("Oct 3");
  expect(dayOf("2025-10-03T09:41:00Z", clock)).toBe("Oct 3, 2025");
  expect(ageOf("2026-12-16T11:58:00Z", clock)).toBe("2 minutes ago");
  expect(ageOf("2026-12-13T12:00:00Z", clock)).toBe("3 days ago");
  expect(ageOf("2026-12-16T11:59:30Z", clock)).toBe("just now");
});

test("a key that isn't base64url reads as unreadable, not as a fingerprint", () => {
  expect(fingerprintOf("!!")).toBe("unreadable key");
  expect(fingerprintOf("AQID")).toBe("unreadable key");
});
