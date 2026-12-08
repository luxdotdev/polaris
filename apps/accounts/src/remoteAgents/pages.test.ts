import { describe, expect, test } from "bun:test";
import { agentsBody, consentBody, type ConsentView } from "./pages.ts";

const view: ConsentView = {
  name: "Example agent",
  host: "agent.example.dev",
  logo: null,
  redirectUri: "https://callback.example.dev/oauth/done?state=1",
  login: "sample-user",
  gateway: "gateway.example.dev",
};

const HOSTILE = `<script>alert(1)</script>"'&`;

const ESCAPED = "&#60;script&#62;alert(1)&#60;/script&#62;&#34;&#39;&#38;";

describe("the consent page", () => {
  test("says where the browser returns, what the gateway reads and when the token expires", () => {
    const page = consentBody(view);

    expect(page).toContain("this browser goes back to <strong>callback.example.dev</strong>.");
    expect(page).toContain("so <strong>gateway.example.dev</strong> can read them.");
    expect(page).toContain("Its access token expires after 15 minutes");
    expect(page).toContain("it stops within 15 minutes.");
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
      gateway: HOSTILE,
    });

    expect(page).not.toContain("<script");
    expect(page).not.toContain('" onerror="');
    expect(page).toContain(`<h1>Connect ${ESCAPED} to Polaris?</h1>`);
    expect(page).toContain(`From <strong>${ESCAPED}</strong>`);
    expect(page).toContain(`Signed in as @${ESCAPED}.`);
    expect(page).toContain(`so <strong>${ESCAPED}</strong> can read them.`);
    expect(page).toContain('src="https://logo.example.dev/a.png&#34; onerror=&#34;alert(1)"');
  });

  test("escapes a hostile redirect host", () => {
    const page = consentBody({ ...view, redirectUri: "https://a&b.example.dev/cb" });

    expect(page).toContain("goes back to <strong>a&#38;b.example.dev</strong>.");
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

  test("lists each agent with Disconnect and when a disconnect takes effect", () => {
    const page = agentsBody("sample-user", [agent]);

    expect(page).toContain("<strong>Example agent</strong>");
    expect(page).toContain("Connected 2026-11-02 · last used never");
    expect(page).toContain('<button name="agent" value="consent-1">Disconnect</button>');
    expect(page).toContain("A disconnected agent stops within 15 minutes.");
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
