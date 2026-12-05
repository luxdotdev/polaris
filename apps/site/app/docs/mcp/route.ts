import { loadBundle } from "@polaris/docs";
import bundle from "@polaris/docs/bundle.json";
import { createDocsHandler } from "../../../lib/docs-mcp";
import { createBundleResolver } from "../../../lib/docs-mcp/versions";

let latest: ReturnType<typeof loadBundle> | undefined;

const handler = createDocsHandler(
  createBundleResolver({
    latest: async () => (latest ??= loadBundle(JSON.stringify(bundle))),
  })
);

export const runtime = "nodejs";

export { handler as GET, handler as POST, handler as DELETE };
