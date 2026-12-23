import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { disclosure, type PhaseInput, phaseOf } from "./model.ts";
import {
  ACCOUNT as account,
  accountsOf as accounts,
  BASE as base,
  NOW,
  ON as on,
  UNREAD as unread,
} from "./preview/fixtures.ts";
import { RemoteAgentsRow } from "./RemoteAgentsRow.tsx";

const render = (input: Partial<PhaseInput>, busy = false) =>
  renderToStaticMarkup(
    <RemoteAgentsRow
      phase={phaseOf({ ...base, ...input })}
      choice={{ grant: ["read", "start", "turn"], permissionMode: null }}
      busy={busy}
      now={NOW}
      onSwitch={() => undefined}
      onChoice={() => undefined}
      onSignIn={() => undefined}
      onRevoke={() => undefined}
      onRetry={() => undefined}
    />
  );

const DISCLOSURE = "Polaris Cloud can read what remote agents send and receive on this host";

/** The switch's markup: Radix renders it as a button with role switch. */
const switchOf = (html: string) => /<button[^>]*role="switch"[^>]*>/.exec(html)?.[0] ?? "";

/** The Grant's rows, up to the agents' list. */
const grantOf = (html: string) =>
  /data-testid="remote-agents-grant"[\s\S]*?(?=data-testid="remote-agents-list"|$)/.exec(
    html
  )?.[0] ?? "";

/** The Grant's toggles and its Permission mode select, not the route's switch. */
const grantControls = (html: string) =>
  [...grantOf(html).matchAll(/<button[^>]*(?:role="switch"|role="combobox")[^>]*>/g)].map(
    (m) => m[0]
  );

describe("the remote agents row in each state", () => {
  test.each<[string, Partial<PhaseInput>, string, "true" | "false", boolean]>([
    ["off, signed in", {}, "Off · as octocat", "false", true],
    ["signing in", { accounts: accounts([], true) }, "Signing in…", "false", false],
    ["turning on", { turningOn: true }, "Turning on…", "true", false],
    ["on", { view: on }, "On · 2 agents", "true", true],
    [
      "error",
      { failure: "HostNameTaken: pick another name" },
      "Couldn&#x27;t turn on",
      "false",
      true,
    ],
    ["host offline, was on", { online: false, view: on }, "On · host offline", "false", false],
    ["host offline, never seen", { online: false, view: null }, "Host offline", "false", false],
  ])("%s: its line, switch, disclosure and grant", (_, input, line, checked, usable) => {
    const html = render(input);
    const control = switchOf(html);

    expect(html).toContain(line);
    expect(control).toContain(`aria-checked="${checked}"`);
    expect(control.includes('disabled=""')).toBe(!usable);
    expect(html).toContain(DISCLOSURE);
    expect(grantControls(html)).toHaveLength(3);
  });

  test("the grant can be chosen before turning on and while on, never while it can't be sent", () => {
    const editable = (input: Partial<PhaseInput>) =>
      grantControls(render(input)).filter((c) => !c.includes('disabled=""')).length;

    expect(editable({})).toBe(3);
    expect(editable({ view: on })).toBe(3);
    expect(editable({ online: false, view: on })).toBe(0);
    expect(editable({ turningOn: true })).toBe(0);
  });

  test("read is always held: said in copy, with no control to turn it off", () => {
    const [read] = grantOf(render({})).split('data-slot="settings-row"').slice(1);

    expect(read).toContain("Read workspaces and agent sessions");
    expect(read).toContain("Always. Approvals, secrets and settings stay yours.");
    expect(read).not.toContain("<button");
    expect(read).not.toContain("<input");
  });

  test("an error says what the gateway or host said", () => {
    expect(render({ failure: "HostNameTaken: pick another name" })).toContain(
      "HostNameTaken: pick another name"
    );
  });

  test("signed out, it offers sign-in and the switch can't turn it on", () => {
    const html = render({ accounts: accounts([{ ...account, signedOutAt: NOW }]) });

    expect(html).toContain("Sign in to Polaris Cloud");
    expect(html).toContain("Off · sign in to turn on");
    expect(switchOf(html)).toContain('disabled=""');
  });

  test("a self-hosted account doesn't count: the gateway takes Polaris Cloud's", () => {
    const html = render({ accounts: accounts([{ ...account, isPolarisCloud: false }]) });

    expect(html).toContain("Sign in to Polaris Cloud");
  });

  test("without user access on the host, it says so and stays off", () => {
    const html = render({ userAccess: false });

    expect(html).toContain("Only a desktop app with user access on this host");
    expect(switchOf(html)).toContain('disabled=""');
  });

  test("on, each agent the account can revoke has Revoke; a revoked one says it can't renew its access", () => {
    const html = render({ view: on });

    expect(html).toContain("Claude");
    expect(html).toContain("2 agent sessions · last used 3h ago");
    expect(html.match(/>Revoke</g)).toHaveLength(1);
    expect(html).toContain("Cursor");
    expect(html).toContain("Revoked · can&#x27;t renew its access");
  });

  test("on with the route's account signed out here, agents can't be revoked from here", () => {
    const html = render({ view: { ...on, accountHere: false } });

    expect(html).not.toContain(">Revoke<");
    expect(html).toContain("Sign in as octocat to revoke");
  });

  test("with the account server out of reach, no agent reads as revoked", () => {
    const html = render({ view: unread });

    expect(html.match(/Can&#x27;t check its access right now/g)).toHaveLength(2);
    expect(html).not.toContain("Revoked");
    expect(html).not.toContain(">Revoke<");
  });

  test("on with no agents yet, it says where to point one", () => {
    const html = render({ view: { ...on, agents: [] } });

    expect(html).toContain("No remote agents yet");
    expect(html).toContain("https://mcp.polaris.lux.dev/mcp");
  });

  test("busy, the switch can't be flipped again", () => {
    expect(switchOf(render({ view: on }, true))).toContain('disabled=""');
  });
});

test("the disclosure names another gateway when the route uses one", () => {
  expect(disclosure("gateway.example")).toStartWith(
    "gateway.example can read what remote agents send and receive"
  );
});
