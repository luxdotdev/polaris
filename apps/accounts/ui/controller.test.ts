import { describe, expect, test } from "bun:test";
import type { Authenticator } from "./ceremony.ts";
import { createController, SIGN_OUT_HERE } from "./controller.ts";
import { fakeApi, fullAccount, refusal, type Scenario } from "./fake.testing.ts";
import { renderScreen } from "./render.ts";
import type { Fetch } from "./request.ts";
import { Page } from "./route.ts";
import { Load } from "./state.ts";
import { LOCKED_TEXT } from "./view/locked.ts";

const never: Authenticator = {
  create: () => Promise.reject(new DOMException("no", "NotAllowedError")),
  get: () => Promise.reject(new DOMException("no", "NotAllowedError")),
};

const fetchOf =
  (api: (request: Request) => Promise<Response>): Fetch =>
  (input, init) =>
    api(new Request(`https://auth.example${input}`, init));

/** A controller on `page` against `fetch`, and what it rendered and where it went. */
const open = (page: Page, fetch: Fetch) => {
  const went: Array<string> = [];

  const controller = createController({
    fetch,
    authenticator: never,
    page,
    deviceName: "Safari, macOS",
    navigate: (path) => went.push(path),
    changed: () => undefined,
  });

  const screen = () =>
    renderScreen({
      page,
      server: "Polaris Cloud",
      clock: { now: new Date(), timeZone: "UTC" },
      ...controller.view(),
    }).text;

  return { controller, went, screen };
};

const onFake = (page: Page, scenario: Scenario = "full") => open(page, fetchOf(fakeApi(scenario)));

const settings = (page: "profile" | "passkeys" | "devices" | "hosts" | "sign-ins") =>
  Page.Settings({ page });

const shownSignIns = (controller: ReturnType<typeof createController>) => {
  const { load } = controller.view().state;

  return Load.$is("Ready")(load) ? load.account.signIns.map((signIn) => signIn.id) : null;
};

describe("Add a passkey for someone who already has one", () => {
  test("a returning sign-in goes on to Account Settings", async () => {
    const { controller, went } = onFake(Page.AddPasskey({ resume: null, another: false }));

    await controller.start();
    expect(went).toEqual(["/account/profile"]);
  });

  test("a returning sign-in with a pending Web App sign-in goes back to its passkey step", async () => {
    const { controller, went } = onFake(Page.AddPasskey({ resume: "cont_1", another: false }));

    await controller.start();
    expect(went).toEqual(["/account?continue=cont_1"]);
  });

  test("Account Settings' Add a passkey stays to add another", async () => {
    const { controller, went } = onFake(Page.AddPasskey({ resume: null, another: true }));

    await controller.start();
    expect(went).toEqual([]);
  });
});

test("an account that lost every passkey after binding a host sees how it stands, not a button that fails", async () => {
  const { controller, screen } = onFake(
    Page.AddPasskey({ resume: null, another: false }),
    "locked"
  );

  await controller.start();
  expect(screen()).toContain(LOCKED_TEXT.replaceAll("'", "&#39;"));
  expect(screen()).not.toContain('data-act="ceremony"');
});

describe("the sidebar's Sign out", () => {
  test("shows it's signing out, says a refusal and offers Try again, then signs out", async () => {
    let refuse = true;
    let release: () => void = () => undefined;
    const api = fakeApi("full");

    const fetch: Fetch = async (path, init) => {
      if (init?.method !== "DELETE") return fetchOf(api)(path, init);
      await new Promise<void>((resolve) => (release = resolve));

      return refuse ? refusal("Unavailable", 503) : new Response(null, { status: 204 });
    };

    const { controller, screen } = open(settings("profile"), fetch);

    await controller.start();
    const first = controller.run(SIGN_OUT_HERE);

    await Bun.sleep(0);
    expect(screen()).toMatch(/disabled aria-busy="true"\s*>\s*Signing out…/);
    release();
    await first;
    expect(screen()).toContain("Couldn&#39;t sign out. Nothing changed; try again.");
    expect(screen()).toMatch(/data-key="here"\s*>\s*Try again/);

    refuse = false;
    const second = controller.run(SIGN_OUT_HERE);

    await Bun.sleep(0);
    release();
    await second;
    expect(screen()).toContain("You&#39;re signed out");
  });
});

test("of two revokes, a read that started between them can't bring the second one's row back", async () => {
  const api = fetchOf(fakeApi("full"));
  const reads: Array<() => void> = [];

  // Reads answer from the server at once but reach the page only when the test lets them.
  const fetch: Fetch = async (path, init) => {
    const response = await api(path, init);

    if (path !== "/v1/account") return response;

    await new Promise<void>((resolve) => reads.push(resolve));

    return response;
  };

  const next = async () => {
    while (reads.length === 0) await Bun.sleep(1);

    return reads.shift() ?? (() => undefined);
  };

  const { controller } = open(settings("sign-ins"), fetch);
  const started = controller.start();

  (await next())();
  await started;

  // The read after the first revoke is answered at once, while the mobile sign-in still exists.
  const first = controller.run("sign-in:si-desktop");
  const stale = await next();
  const second = controller.run("sign-in:si-mobile");

  (await next())();
  await second;
  stale();
  await first;

  expect(shownSignIns(controller)).toEqual(["si-safari", "si-firefox"]);
});

test("a confirm's button shows its verb, so a long device name wraps above it, and keeps the full name for assistive tech", async () => {
  const name = "Firefox Developer Edition on a very long workstation name, Linux";
  const account = fullAccount(new Date());

  const long = fetchOf(async (request) =>
    new URL(request.url).pathname === "/v1/account"
      ? Response.json({
          ...account,
          browsers: account.browsers.map((b) => (b.current ? b : { ...b, deviceName: name })),
        })
      : fakeApi("full")(request)
  );

  const wide = open(settings("devices"), long);

  await wide.controller.start();
  wide.controller.ask("browser:br-firefox");
  expect(wide.screen()).toMatch(
    new RegExp(`aria-label="Revoke ${name}"\\s*>\\s*Revoke\\s*</button>`)
  );
});

test("Hosts says turning off Web App access in the Desktop App is what stops a host and takes it off the list", async () => {
  const { controller, screen } = onFake(settings("hosts"));

  await controller.start();
  expect(screen()).toContain(
    "To stop a host admitting browsers, turn off its Web App access in the Desktop App, under Settings › Hosts › Remote access. That cuts it off at once and takes it off this list."
  );
});
