import { defineProvider, oauth2 } from "apps";
import { mcpHealth } from "apps/mcp";

/** Polaris Cloud's gateway. A self-hosted gateway is added by its own URL instead. */
export const url = "https://mcp.polaris.lux.dev/mcp";

export const headers = (account: { fields: { access_token: string } }) => ({
  Authorization: "Bearer " + account.fields.access_token,
});

export const polaris = defineProvider({
  name: "Polaris",
  hosts: ["mcp.polaris.lux.dev"],
  auth: {
    oauth: oauth2({
      // The gateway's protected-resource metadata names the Account Server and the resource.
      discover: url,
      scopes: ["agent", "offline_access"],
    }),
  },
  health: (check) => mcpHealth(check, { url, headers: headers(check.account) }),
});
