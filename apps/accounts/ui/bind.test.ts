import { describe, expect, test } from "bun:test";
import type { Authenticator } from "./ceremony.ts";
import { createController } from "./controller.ts";
import {
  BIND_HASH,
  dismissedAuthenticator,
  fakeApi,
  type Scenario,
  willingAuthenticator,
} from "./fake.testing.ts";
import { Bind } from "./flows.ts";
import { renderScreen } from "./render.ts";
import { Page, pageOf } from "./route.ts";

const binding = (
  options: {
    readonly scenario?: Scenario;
    readonly authenticator?: Authenticator;
    readonly hash?: string;
    /** The server's bind-details never answers. */
    readonly unreachable?: boolean;
  } = {}
) => {
  const now = new Date("2026-12-16T09:40:00.000Z");
  const api = fakeApi(options.scenario ?? "full", () => now);
  const page = Page.BindHost({ bindHost: options.hash ?? BIND_HASH });

  const controller = createController({
    fetch: (input, init) =>
      options.unreachable === true && input.endsWith("/bind-details")
        ? Promise.reject(new TypeError("Failed to fetch"))
        : api(new Request(`https://auth.example${input}`, init)),
    authenticator: options.authenticator ?? willingAuthenticator,
    page,
    deviceName: "Safari, macOS",
    navigate: () => undefined,
    changed: () => undefined,
  });

  const screen = () =>
    renderScreen({
      page,
      server: "Polaris Cloud",
      clock: { now, timeZone: "UTC" },
      ...controller.view(),
    }).text;

  return { controller, screen, bind: () => controller.view().bind };
};

describe("the page the Desktop App opens", () => {
  test("is the binding approval only for a whole registration hash", () => {
    const at = (hash: string) => pageOf(new URL(`https://auth.example/account${hash}`));

    expect(at(`#bindHost=${BIND_HASH}`)).toEqual(Page.BindHost({ bindHost: BIND_HASH }));
    expect(at(`#bindHost=${BIND_HASH.slice(1)}`)).toEqual(Page.Settings({ page: "profile" }));
    expect(at(`#bindHost=${BIND_HASH.toUpperCase()}`)).toEqual(Page.Settings({ page: "profile" }));
  });
});

describe("approving a host's binding", () => {
  test("names the host, the asking app and the account before anything is approved", async () => {
    const { controller, screen } = binding();
    await controller.start();

    expect(screen()).toContain("A Desktop App asked to open Mac mini in the Web App for @rvale");
    expect(screen()).toContain("Polaris on Rowan&#39;s MacBook Pro");
    expect(screen()).toContain("relay.polaris.lux.dev");
    expect(screen()).toContain("Approve binding Mac mini");
    expect(screen()).toContain("Don&#39;t approve");
  });

  test("a passkey approves it, and the page says the Desktop App finishes", async () => {
    const first = binding();
    await first.controller.start();
    await first.controller.flow("bind-approve");

    expect(Bind.$is("Approved")(first.bind())).toBe(true);
    expect(first.screen()).toContain("Mac mini is approved");
  });

  test("a dismissed passkey sheet keeps the request open with the reason", async () => {
    const { controller, bind, screen } = binding({ authenticator: dismissedAuthenticator });
    await controller.start();
    await controller.flow("bind-approve");

    const after = bind();
    expect(Bind.$is("Asking")(after) && after.reason).toBe(
      "The passkey step was cancelled or timed out. Try again when you're ready."
    );
    expect(screen()).toContain('role="alert"');
  });

  test("declining binds nothing and says what happens in the Desktop App", async () => {
    const { controller, screen, bind } = binding();
    await controller.start();
    await controller.flow("bind-decline");

    expect(Bind.$is("Declined")(bind())).toBe(true);
    expect(screen()).toContain("Nothing was bound");
  });

  test("a request that expired or was answered reads as no longer open", async () => {
    const { controller, screen, bind } = binding({ hash: "c1".repeat(32) });
    await controller.start();

    expect(bind()).toEqual(Bind.Gone());
    expect(screen()).toContain("turn Web App access on again");
  });

  test("without a passkey there's nothing to approve with", async () => {
    const { controller, bind } = binding({ scenario: "locked" });
    await controller.start();
    await controller.flow("bind-approve");

    expect(bind()).toEqual(Bind.NoPasskey());
  });

  test("signed out, it says how to come back to this request", async () => {
    const { controller, screen } = binding({ scenario: "signed-out" });
    await controller.start();

    expect(screen()).toContain("choose Open Account Settings again in the Desktop App");
  });

  test("a server that doesn't answer offers Try again", async () => {
    const { controller, screen } = binding({ unreachable: true });
    await controller.start();

    expect(screen()).toContain("This server didn&#39;t answer. Try again.");
    expect(screen()).toContain('data-act="bind-retry"');
  });
});
