import { describe, expect, test } from "bun:test";
import { agentsBody, asksOffline, consentBody, gatewaysOf, type ConsentView } from "./pages.ts";

const view: ConsentView = {
  name: "Example agent",
  host: "agent.example.dev",
  logo: null,
  redirectUri: "https://callback.example.dev/oauth/done?state=1",
  login: "sample-user",
  gateways: ["gateway.example.dev"],
  telemetry: false,
  renews: true,
};

const HOSTILE = `<script>alert(1)</script>"'&`;

const ESCAPED = "&#60;script&#62;alert(1)&#60;/script&#62;&#34;&#39;&#38;";

describe("the consent page", () => {
  test("says where the browser returns, what the gateway reads and how long the token lasts", () => {
    const page = consentBody(view);

    expect(page).toContain("this browser goes back to <strong>callback.example.dev</strong>.");
    expect(page).toContain("so <strong>gateway.example.dev</strong> can read them.");
    expect(page).toContain(
      "Its access token lasts 15 minutes, and the agent can renew it without asking you again."
    );
  });

  test("for Product Telemetry, says it only reads the dashboards and names no gateway or agent sessions", () => {
    const page = consentBody({ ...view, telemetry: true });

    expect(page).toContain("It can read Polaris's Product Telemetry dashboards");
    expect(page).toContain("It can't change anything or reach your hosts.");
    expect(page).not.toContain("gateway");
    expect(page).not.toContain("agent sessions");
    expect(page).not.toContain("Agent sessions");
  });

  test("says Disconnect ends renewal and the current token, not the agent sessions", () => {
    const page = consentBody(view);

    expect(page).toContain(
      "it can't renew its access after that, and the access token it already holds keeps working until it expires, plus a short allowance for clock differences. Agent sessions it started keep running."
    );
    expect(page).not.toContain("stops within");
    expect(page).not.toContain("the agent renews it");
    expect(page).not.toContain("loses it when");
  });

  test("without offline access, says the agent has to connect again when its token expires and offers no renewal", () => {
    const page = consentBody({ ...view, renews: false });

    expect(page).toContain(
      'Its access token lasts 15 minutes; after that the agent has to connect again. Disconnect it any time on <a href="/remote-agents">Remote agents</a>: the access token it already holds keeps working until it expires, plus a short allowance for clock differences. Agent sessions it started keep running.'
    );
    expect(page).not.toContain("renew");
  });

  test.each([
    ["openid offline_access", true],
    ["offline_access", true],
    ["openid profile", false],
    ["openid offline_accessx", false],
    ["", false],
    [null, false],
  ])("scope %p renews: %p", (scope, renews) => {
    expect(asksOffline(scope)).toBe(renews);
  });

  test.each([
    ["com.example.agent:/callback", "com.example.agent:"],
    ["com.example.agent://localhost/callback", "com.example.agent:"],
    ["x-agent://127.0.0.1:9/cb", "x-agent:"],
  ])("names a private-use redirect %p by its scheme", (redirectUri, scheme) => {
    const page = consentBody({ ...view, redirectUri });

    expect(page).toContain(
      `this browser opens an app that handles <strong>${scheme}</strong> links.`
    );
    expect(page).not.toContain("an app on this computer");
    expect(page).not.toContain("<strong></strong>");
  });

  test("names every gateway host", () => {
    expect(consentBody({ ...view, gateways: ["a.example.dev", "b.example.dev"] })).toContain(
      "so <strong>a.example.dev</strong> and <strong>b.example.dev</strong> can read them."
    );
    expect(
      consentBody({ ...view, gateways: ["a.example.dev", "b.example.dev", "c.example.dev"] })
    ).toContain(
      "so <strong>a.example.dev</strong>, <strong>b.example.dev</strong> and <strong>c.example.dev</strong> can read them."
    );
    expect(consentBody({ ...view, gateways: [] })).toContain(
      "pass through the Polaris gateway, which can read them."
    );
  });

  test("names a loopback redirect as an app on this computer", () => {
    const page = consentBody({ ...view, redirectUri: "http://127.0.0.1:43123/callback" });

    expect(page).toContain(
      "goes back to an app on this computer (<strong>127.0.0.1:43123</strong>)."
    );
  });

  test("offers Connect and Cancel with the accept and deny answers", () => {
    const page = consentBody(view);

    expect(page).toContain(
      '<form method="post"><button name="action" value="accept">Connect</button><button name="action" value="deny">Cancel</button></form>'
    );
    expect(page).not.toContain("Refuse");
  });

  test("escapes a hostile client name, login, logo and hosts", () => {
    const page = consentBody({
      name: HOSTILE,
      host: HOSTILE,
      logo: `https://logo.example.dev/a.png" onerror="alert(1)`,
      redirectUri: null,
      login: HOSTILE,
      gateways: [HOSTILE, `${HOSTILE}2`],
      telemetry: false,
      renews: true,
    });

    expect(page).not.toContain("<script");
    expect(page).not.toContain('" onerror="');
    expect(page).toContain(`<h1>Connect ${ESCAPED} to Polaris?</h1>`);
    expect(page).toContain(`From <strong>${ESCAPED}</strong>`);
    expect(page).toContain(`Signed in as @${ESCAPED}.`);
    expect(page).toContain(
      `so <strong>${ESCAPED}</strong> and <strong>${ESCAPED}2</strong> can read them.`
    );
    expect(page).toContain('src="https://logo.example.dev/a.png&#34; onerror=&#34;alert(1)"');
  });

  test("escapes a hostile redirect host", () => {
    const page = consentBody({ ...view, redirectUri: "https://a&b.example.dev/cb" });

    expect(page).toContain("goes back to <strong>a&#38;b.example.dev</strong>.");
  });
});

describe("the gateways a consent names", () => {
  test("are every requested resource's host, once each", () => {
    expect(
      gatewaysOf(
        [
          "https://a.example.dev/mcp",
          "https://b.example.dev/mcp",
          "https://a.example.dev/other",
          "not a url",
        ],
        ["https://default.example.dev/mcp"]
      )
    ).toEqual(["a.example.dev", "b.example.dev"]);
  });

  test("are every configured resource's host when none is requested, since the code isn't bound to one", () => {
    expect(
      gatewaysOf(
        [],
        [
          "https://default.example.dev/mcp",
          "https://second.example.dev/mcp",
          "https://default.example.dev/other",
        ]
      )
    ).toEqual(["default.example.dev", "second.example.dev"]);
  });

  test("escape every configured host on the consent page when none is requested", () => {
    const gateways = gatewaysOf(
      [],
      ["https://a&b.example.dev/mcp", "https://second.example.dev/mcp"]
    );

    expect(consentBody({ ...view, gateways })).toContain(
      "so <strong>a&#38;b.example.dev</strong> and <strong>second.example.dev</strong> can read them."
    );
  });
});

describe("the remote agents page", () => {
  const agent = {
    agentId: "consent-1",
    clientId: "https://agent.example.dev/client.json",
    name: "Example agent",
    connectedAt: new Date("2026-11-02T10:00:00Z"),
    lastUsedAt: null,
  };

  test("lists each agent with Disconnect and what a disconnect ends", () => {
    const page = agentsBody("sample-user", [agent]);

    expect(page).toContain("<strong>Example agent</strong>");
    expect(page).toContain("Connected 2026-11-02 · last used never");
    expect(page).toContain('<button name="agent" value="consent-1">Disconnect</button>');
    expect(page).toContain(
      "A disconnected agent can't renew its access, and the access token it already holds keeps working until it expires, plus a short allowance for clock differences. Agent sessions it started keep running."
    );
  });

  test("escapes a hostile agent name, id and login", () => {
    const page = agentsBody(HOSTILE, [
      { ...agent, name: HOSTILE, agentId: `x" formaction="https://evil.example` },
    ]);

    expect(page).not.toContain("<script");
    expect(page).toContain(`<strong>${ESCAPED}</strong>`);
    expect(page).toContain(`Signed in as @${ESCAPED}.`);
    expect(page).toContain('value="x&#34; formaction=&#34;https://evil.example"');
  });
});
