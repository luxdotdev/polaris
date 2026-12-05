import { accountRouter, defineApp } from "apps";
import { mcpRouter } from "apps/mcp";
import { icons } from "./icons.js";
import { headers, polaris, url } from "./provider.js";

const requirements = { user: { accounts: { polaris: polaris.many() } }, icons };

export default defineApp(requirements, async ({ cache, signal, user }) => ({
  tools: await accountRouter(
    user?.accounts.polaris ?? [],
    (account) =>
      mcpRouter(
        { url, account, headers: headers(account), cache, signal },
        { hosts: "query", delegate: "mutation", session: "mutation" },
      ),
    { signal },
  ),
}));
