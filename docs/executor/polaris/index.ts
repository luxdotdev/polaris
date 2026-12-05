import { accountRouter, defineApp, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icons.js";
import { headers, polaris, url } from "./provider.js";

const requirements = { user: { accounts: { polaris: polaris.many() } }, icons };

export default defineApp(requirements, async ({ cache, signal, user }) => ({
  tools: await accountRouter(
    user?.accounts.polaris ?? [],
    async (account) =>
      // delegate starts work on one of the user's machines, so Executor asks first.
      withApprovals(
        await mcpRouter(
          { url, account, headers: headers(account), cache, signal },
          { hosts: "query", delegate: "mutation", session: "mutation" },
        ),
        (_tool, name) => (name === "delegate" ? always() : undefined),
      ),
    { signal },
  ),
}));
